import logging
logger = logging.getLogger(__name__)

"""
Light Response Generator - LightRAG 전체 파이프라인 오케스트레이터

쿼리 키워드 추출 → 이중 레벨 검색 → 컨텍스트 조립 → LLM 응답 생성
의 전체 파이프라인을 관리한다.
"""
import os
import re
import networkx as nx
from typing import Dict, Any, Optional
from dotenv import load_dotenv
from src.utils.model_defaults import DEFAULT_RESEARCH_MODEL

load_dotenv()

from .kg_storage import KGStorage
from .keyword_extractor import KeywordExtractor
from .light_retriever import LightRetriever
from .light_context_builder import LightContextBuilder
from .paper_identity import PaperSourceIndex
from src.utils.openai_responses_compat import create_chat_completion

try:
    from openai import OpenAI
    OPENAI_AVAILABLE = True
except ImportError:
    OPENAI_AVAILABLE = False


class LightResponseGenerator:
    """LightRAG 전체 파이프라인 오케스트레이터"""

    SYSTEM_PROMPT = """You are an expert academic research assistant with deep knowledge of scientific papers.
You provide comprehensive, well-structured answers based on the knowledge graph context provided.
Always cite specific entities, methods, and papers when making claims.
If the context is insufficient to fully answer the query, acknowledge the limitations."""

    RESPONSE_PROMPT = """Based on the following knowledge graph context about academic papers, answer the user's query comprehensively.

## Knowledge Graph Context
{context}

## User Query
{query}

## Instructions
1. Provide a direct, comprehensive answer to the query
2. Reference specific entities (methods, datasets, concepts) from the context
3. Explain relationships between entities when relevant
4. Include at least one listed source marker such as [S1] and use only markers linked to the supporting passages. A text match does not identify an exact paper edition or verify a claim.
5. Note any gaps or limitations in the available information

Answer:"""

    def __init__(
        self,
        kg: nx.Graph,
        paper_graph: Optional[nx.MultiDiGraph] = None,
        storage: Optional[KGStorage] = None,
        llm_model: str = DEFAULT_RESEARCH_MODEL,
        storage_dir: str = "data/light_rag",
    ):
        self.kg = kg
        self.paper_graph = paper_graph
        self.storage = storage or KGStorage(storage_dir)

        api_key = os.getenv("OPENAI_API_KEY")
        if not OPENAI_AVAILABLE or not api_key:
            raise ValueError("OpenAI package and API key are required")

        self.llm_client = OpenAI(api_key=api_key)
        self.llm_model = llm_model

        self.keyword_extractor = KeywordExtractor()
        self.retriever = LightRetriever(kg, paper_graph, self.storage)
        self.context_builder = LightContextBuilder()
        self.source_index = PaperSourceIndex(paper_graph, self.storage.chunk_kv)

    def generate(
        self,
        query: str,
        mode: str = "hybrid",
        top_k: int = 10,
        temperature: float = 0.7,
    ) -> Dict[str, Any]:
        """전체 LightRAG 파이프라인 실행"""

        # 1. 쿼리 키워드 추출
        logger.info("  [1/4] Extracting keywords...")
        keywords = self.keyword_extractor.extract_keywords(query)
        logger.info(f"    Low-level: {keywords['low_level']}")
        logger.info(f"    High-level: {keywords['high_level']}")

        # 2. 이중 레벨 검색
        logger.info(f"  [2/4] Retrieving (mode={mode})...")
        retrieval_result = self.retriever.retrieve(query, keywords, mode=mode, top_k=top_k)
        logger.info(f"    Found: {len(retrieval_result.get('entities', []))} entities, "
              f"{len(retrieval_result.get('relationships', []))} relations, "
              f"{len(retrieval_result.get('paper_ids', []))} papers")

        # 3. 컨텍스트 조립
        logger.info("  [3/4] Building context...")
        retrieval_result = self.source_index.align(retrieval_result)
        context = self.context_builder.build_context(
            retrieval_result, query, self.paper_graph
        )

        # 4. LLM 응답 생성
        logger.info("  [4/4] Generating response...")
        papers = self._get_source_papers(
            retrieval_result["paper_ids"], matches=retrieval_result["match_basis"]
        )
        if not papers:
            answer_status = "insufficient_evidence"
            answer = "출처를 확인할 수 있는 근거를 찾지 못해 답변을 보류합니다."
        else:
            answer = self._generate_llm_response(context, query, temperature)
            # This checks the citation namespace, not semantic entailment.
            markers = set(re.findall(r"\[S[^\]\n]*\]", answer or ""))
            allowed = {f"[S{p['ref']}]" for p in papers}
            if answer is None:
                answer_status = "unavailable"
                answer = "답변 생성 서비스를 사용할 수 없습니다."
            elif not markers or not markers <= allowed:
                answer_status = "unverifiable_citations"
                answer = "생성된 답변의 출처 번호를 확인할 수 없어 답변을 보류합니다."
            else:
                answer_status = "generated"

        # 결과 조립
        structured_context = self.context_builder.build_structured_context(
            retrieval_result, query
        )

        return {
            "answer": answer,
            "answer_status": answer_status,
            "query": query,
            "mode": mode,
            "keywords": keywords,
            "retrieval": {
                "entities": structured_context["entities"][:10],
                "relationships": structured_context["relationships"][:10],
                "paper_count": structured_context["paper_count"],
                "source_resolution": retrieval_result["source_resolution"],
            },
            "source_papers": papers,
            "statistics": {
                "entities_found": len(retrieval_result.get("entities", [])),
                "relationships_found": len(retrieval_result.get("relationships", [])),
                "papers_found": len(retrieval_result.get("paper_ids", [])),
                "chunks_found": len(retrieval_result.get("chunks", [])),
                "kg_total_nodes": self.kg.number_of_nodes(),
                "kg_total_edges": self.kg.number_of_edges(),
            },
        }

    def _generate_llm_response(
        self, context: str, query: str, temperature: float = 0.7
    ) -> Optional[str]:
        """LLM 응답 생성"""
        prompt = self.RESPONSE_PROMPT.format(context=context, query=query)

        try:
            response = create_chat_completion(self.llm_client,
                model=self.llm_model,
                messages=[
                    {"role": "system", "content": self.SYSTEM_PROMPT},
                    {"role": "user", "content": prompt},
                ],
                temperature=temperature,
            )
            return response.choices[0].message.content or ""
        except Exception:
            logger.warning("LightRAG synthesis unavailable")
            return None

    def _get_source_papers(self, paper_ids: list, *, matches: Optional[dict] = None) -> list:
        """출처 논문 정보 수집"""
        papers = []
        if not self.paper_graph:
            return papers

        if matches is None:
            matches = {}
            for key in paper_ids[:15]:
                match = self.source_index.resolve(key)
                if match.status == "matched":
                    matches[match.node_id] = match.basis

        for ref, (pid, basis) in enumerate(matches.items(), 1):
            if pid in self.paper_graph:
                paper = self.paper_graph.nodes[pid]
                papers.append({
                    "ref": ref,
                    "paper_id": pid,
                    "match_basis": basis,
                    "doi": paper.get("doi", ""),
                    "arxiv_id": paper.get("arxiv_id", ""),
                    "title": paper.get("title", pid),
                    "authors": (paper.get("authors") or [])[:5],
                    "published_date": paper.get("published_date", ""),
                    "url": paper.get("url", ""),
                    "source": paper.get("source", ""),
                })

        return papers

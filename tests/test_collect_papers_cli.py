"""Keep the standalone collection CLI's behavior stable during relocation."""

from pathlib import Path
import runpy
from unittest.mock import Mock, call

import pytest

from app.SearchAgent import search_agent
from app import LangGraphUI


CLI_PATH = Path(__file__).resolve().parents[1] / "scripts" / "collect_papers.py"


@pytest.fixture
def collection_agent(monkeypatch):
    agent = Mock()
    agent.get_saved_papers_count.side_effect = [10, 12]
    agent.search_all_sources.return_value = {"arxiv": [{"title": "Test paper"}]}
    agent.save_papers.return_value = {
        "success": True, "new_papers": 1, "duplicates": 0,
    }
    agent.collect_references.return_value = {
        "papers_processed": 2, "references_found": 3, "total_papers": 15,
    }
    agent.extract_full_texts.return_value = {
        "papers_processed": 1, "texts_extracted": 1, "already_exists": 0,
        "failed": 0, "total_papers": 15,
    }
    factory = Mock(return_value=agent)
    monkeypatch.setattr(search_agent, "SearchAgent", factory)
    return factory, agent


def test_collection_cli_forwards_search_and_postprocessing_options(
    monkeypatch, collection_agent, capsys,
):
    factory, agent = collection_agent
    monkeypatch.setattr("sys.argv", [
        str(CLI_PATH), "-q", "graph learning", "paper search", "-n", "3",
        "--openai-api-key", "test-key", "--collect-references", "--max-refs", "7",
        "--max-papers", "2", "--extract-text", "--max-texts", "1",
    ])
    runpy.run_path(str(CLI_PATH), run_name="__main__")

    assert factory.call_args_list == [call(openai_api_key="test-key")] * 3
    assert agent.search_all_sources.call_args_list == [
        call("graph learning", max_results_per_source=3),
        call("paper search", max_results_per_source=3),
    ]
    assert agent.save_papers.call_args_list == [
        call(agent.search_all_sources.return_value, "graph learning"),
        call(agent.search_all_sources.return_value, "paper search"),
    ]
    agent.collect_references.assert_called_once_with(
        max_references_per_paper=7, max_papers=2,
    )
    agent.extract_full_texts.assert_called_once_with(max_papers=1)
    assert "새로 추가: 2개" in capsys.readouterr().out


def test_interactive_cli_preserves_query_splitting_and_default_limit(
    monkeypatch, collection_agent,
):
    _, agent = collection_agent
    monkeypatch.setattr("sys.argv", [str(CLI_PATH)])
    monkeypatch.setattr("builtins.input", lambda _: " graph learning, , paper search ")
    runpy.run_path(str(CLI_PATH), run_name="__main__")

    assert agent.search_all_sources.call_args_list == [
        call("graph learning", max_results_per_source=50),
        call("paper search", max_results_per_source=50),
    ]
    agent.collect_references.assert_not_called()
    agent.extract_full_texts.assert_not_called()


def test_langgraph_flag_dispatches_without_collecting(monkeypatch, collection_agent):
    factory, _ = collection_agent
    runner = Mock()
    monkeypatch.setattr(LangGraphUI, "run_langgraph_cli", runner)
    monkeypatch.setattr("sys.argv", [str(CLI_PATH), "--langgraph-ui"])

    with pytest.raises(SystemExit) as stopped:
        runpy.run_path(str(CLI_PATH), run_name="__main__")

    assert stopped.value.code == 0
    runner.assert_called_once_with()
    factory.assert_not_called()

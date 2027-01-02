# Design

## Source of truth
Active, refreshed 2027-01-01. [Product design](docs/DESIGN.md) governs the whole site. This companion covers the research conversation in `web-ui/src/components/conversation/`, its reply composer and the shared paper list. Evidence comes from `data/samples/conversations/`, `app/assistant/turn_runner.py` (latest search and numbered references), `app/assistant/tools.py` (search blocks), and the rendered React views. The examples illustrate workflows, not usage frequencies.

## Brand
Use the site's calm, Korean-first academic voice. Retain the mascot, dark and light palettes, and verifiable links to papers. Avoid implying that viewing a paper changes the assistant's memory.

## Product goals
Readers should encounter their question and the beginning of its answer together, connect each claim to its source and know what “12번” will mean before sending. No changes to model routing, tracking or personal data collection.

## Personas and jobs
A researcher returning to a saved comparison wants to recover the question, inspect an older citation, and ask about one or more papers. A visitor evaluating a public example needs to see how the investigation began.

## Information architecture
- `/c/:id` opens at the latest exchange. `/samples/:slug` starts at the first question, with no writable composer.
- Thread order follows the conversation. Keep the search scope and any incomplete coverage visible, with larger previews and references expandable. Research materials offer evidence, list, graph, comparison, review and PDF views where available.
- The reply area points to the most recent search. Earlier citations retain their original results even for repeated queries. Use the turn sequence as identity.

## Design principles
Keep the answer in view. Let readers open evidence on demand. Show the exact number the server recognizes, including in the full list. Selecting a paper inspects it. Adding a number to a draft is a separate action and never sends the draft.

## Visual language
Reuse the theme tokens in `web-ui/src/index.css`, indigo actions, Pretendard, 1.75 or greater body line height, fine dividers and a restrained composer. Keep meaningful text visible without hover. Keep motion optional.

## Components
Reuse HomeComposer, HomeSidebar, PaperList and DetailPanel. ConversationPage owns the active search and reading position. ArtifactPanel owns materials navigation. Keep the shared shell in Workspace.css, and scope the thread, evidence panel and map to their own component stylesheets.

## Research workspace
Use the full-height workspace for the home, conversations, public samples, the research library, the report reader and curricula. Pages beside the sidebar that own one task use `.ws-page` with a `.ws-page-top` bar. The classic search route retains its existing navigation. Direct sample links open at the question. Preserve the written question across navigation and login cancellation. Local PDF previews stay on the device. Only a separate confirmation sends the approved title and extracted text for storage. On small screens use a drawer, keep the sample sign-in action compact and reserve space for analytics consent.

The shared sidebar links directly to AI 연구실 at `/mypage?library=lab` on both desktop and mobile. Keep this destination behind the existing sign-in boundary. Preserve the user's active project in router state without putting its name, ID or questions in the URL. Without an existing selection, show the most recently updated project. An unavailable selection requires an explicit replacement. Start a new project using the shared editor. Opening one of the nine tools selects the corresponding workspace view without submitting a query or running an experiment.

### AI Lab project and tool selection

- Start with the current project and a concrete action. Give the project switch a visible name and a keyboard control. Keep project creation secondary unless the researcher has no projects. Make source linking open the active editor directly. Preserve the existing conflict, draft and delete safeguards.
- A researcher reviewing a hypothesis needs to distinguish reading the original text from checking a logical implication. Group tools by research job. Show the required inputs in the detailed view. Offer a compact grid for small screens without losing those explanations.
- Without projects, open an editable example notebook. With a project, make the same notebook available through 예제 열기. Use a narrow task index on desktop and an expandable, grouped tool menu on smaller screens. Do not fill empty states with disabled shortcuts, hero illustrations or colored feature cards. Let the data table, comparison axis, plain text and source quotations carry the hierarchy.
- Preserve temporary edits only in the current document and login, including same-tab route changes. Clear them on explicit discard, account changes, refresh or logout. Never put drafts in browser storage or history state. Expose manual downloads. Example editing never writes to projects. Only the plan template can be reviewed for an empty project design and explicitly saved. Keep source excerpts, example measurements, decisions and pasted data out of that template. The conditional reasoning example is a truth table.
- The current project shows its research question, conflicting observations and findings. Query saved experiment and judgment details only on request. Switching projects or returning from the editor invalidates the previous result.
- Present paired data on one labeled, fixed zero-centered scale. Disclose out-of-range values, declines and missing comparison conditions next to arithmetic results. Explicitly distinguish statistical inference and never imply automatic adoption. Mark the threshold used for a copied prediction table and preserve user edits until replacement is confirmed.
- Use the workspace theme tokens, ink text, fine rules and indigo selection. Reserve signed color cues for actual differences and counterexamples. Honor reduced motion and keyboard focus, and treat the analytics banner as occupied space.
- The project header counts only explicit saved records and available completed reviews. Unknown or loading counts stay unreported. Do not fetch notebooks or infer PDF, experiment or approval status on the landing page. A shortcut may reopen a tool chosen for this project during this visit. No activity is persisted and no unsaved work is implied.
- Verify first use, partial and failed data, stale selection, project changes, native dialogs, keyboard return, long titles, resize across the drawer breakpoint, both themes and a 320px viewport. Keep all nine direct tool entry points.

The research library uses the existing /mypage route with library=history, saved or reviews. It is the only list of saved papers: moving topics and deleting happen there in a selection mode. /mypage with a bookmark or review is the reader; without either it goes to the saved list. A saved conversation reopens by id. Starting a new search from previous text requires an explicit send. A review link carries its session id and opens the matching bookmark or review. Pins are local to the account on this device. Tab-scoped reading positions apply only when the last question still matches.

The address decides what is open in /curriculum. Without a course it is a catalogue; with one it shows the outline and papers, plus the paper detail once one is chosen. Below 1240px the detail replaces the papers, and below 860px the outline is a native module picker. Choosing another module or opening a paper from the list adds one Back step; moving between open papers replaces it, and closing a paper opened from the list takes that step back. The paper panel leads with opening the paper and pairs the read mark with the next paper. The catalogue has two shelves that read differently. 내 커리큘럼 is the reader's own: one bordered surface, newest first, whose rows say how a course was made, when, from which real courses and until when its share link opens. Rename, share and delete are in each row's ⋯ menu and, as the same list, in the course's top bar (one ⋯ menu below 860px). The create button sits in this shelf's header; an empty shelf explains what it gives and offers example topics. 추천 코스 is a map for choosing: 기초, 분야별 강의 and 주제 종합 in learning order along one thin line, and rows that lead with the Korean field, then size, years, prerequisites and the course to take first. A row adds one line when the reader already read or owns some of its papers, and those courses come first in their group. Each row is one stretched link; controls inside it sit above that link. Progress follows the required papers when they are counted, with the total second, and a course whose required papers are all read is finished. The list narrows by state or by words in the name, field and description. Closing the create dialog leaves the build running while the reader stays on /curriculum: the shelf shows it as its first row, and the finished course is offered by a notice that stays until followed or closed, never by moving the reader. When a control goes away with the keyboard on it, the keyboard goes to the page. 이어서 학습 follows the last course where a paper was opened or marked read, names the first unread paper and links to it, and disappears once the course is finished. In the outline the weeks form a path whose markers show not started, in progress and finished next to the written count; in the list each paper's number turns into a check when it is read, and the next unread paper says so.

Call these places 내 연구, 저장한 논문, 커리큘럼 and 블로그 everywhere. Open modal dialogs with `useModalDialog` so focus returns to the control that opened them, and never let the second click of a double-click confirm a permanent deletion.

## Project evidence notebook

The project workspace under 내 연구 uses the existing modal and keeps the selected project visible. This section covers the three tasks in `ProjectWorkspace.tsx`, `WorkspaceSources.tsx`, `WorkspaceDocuments.tsx` and `EvidenceMatrix.tsx`. The first desktop and 390px renders of the evidence notebook informed the layout.

- Put the project and the task switcher in the top bar. Keep comparison selections, the current question and unsaved edits intact across tasks. Use a fixed save area with visible draft, success, conflict and discard states.
- Pair a lightly tinted context column with a reading surface. Materials belong beside the question, notes beside their comparison, and cited evidence and past decisions beside the experiment plan. Avoid nesting boxes around each field. On phones, stack the two surfaces and provide a shortcut for moving to a long comparison.
- Use the existing Pretendard font and workspace theme colors. Distinguish the source type in words and icons, use indigo for actions, and reserve warm and jade accents for held and comparable results. Status text and the reference column must remain legible while scrolling.
- Keep the AI option off by default. Show the transfer scope beside the switch. Selecting a PDF is separate from approving text storage. Notes stay excluded from file exports until explicitly selected.
- Test mobile and desktop, both themes, keyboard focus and dismissal, long mixed-language passages, zero, two and four selected cards, source changes, and decisions with and without prior history. Preserve the saved order and the exact comparison rules.

### Quantitative comparison and experiment design

Put the selected baseline, candidate, and signed change above the full evidence table. Provide an explicit baseline switch and name the two arms on phones. Show percentage points and relative percentages separately. An increase alone does not imply a better result. Keep the original units, the full comparison and a clear reason when subtraction is held. Use the existing workspace palette, responsive rails and compact tabular numerals.

When the reader chooses to draft an experiment, preview the conditions before editing. Never import an author’s reported scores into the user's observation rows. Show judgments on reported values separately from paired trial means. Require a stated direction and minimum gain before judging a target. Let users save incomplete plans, protect recorded pairs against unintended truncation, and keep the design used at the time of each decision. No automatic publication, model calls or external experiment execution.

### Research agent review and replay

The fourth notebook task keeps proposals and approved work distinct. Reuse the evidence rail for new reviews, file-based evaluation and recent proposals. On narrow screens put the actions above the detail and collapse the archive. Keep the source pair and status beside the numeric result. Mark external model review as opt-in and explain which fields leave the server. Show file checks, overall and group accuracy, and p95 latency separately. Approval is explicit and preserves existing observations. A review may suggest an experiment even when a direct comparison is held.

### Guided project research

The inline research agent opens in a real project. Show the goal and explicitly selected evidence, with separate opt-ins for local semantic ranking, saved measurements and a completed benchmark. Lead the result with evidence locations and the next decision. Keep measured arithmetic, reported values and the formal benchmark check distinct. Put tool steps in a disclosure and show the actual fallback. Require separate review before pinning, staging a proposal and applying a design. Editing inputs invalidates previous actions. Preserve proposal and benchmark identities across handoff.

### Bounded routing experiments

Use the agent tab's third action for offline threshold search. Preview the exact input versions, candidate limits, time and row budget before starting. Keep exploration history separate from the locked confirmation sample. Show why each threshold was tried, the observed change and any breached guardrail. Always label simulated latency as an estimate. Use persistent controls for pause, resume, stop and the final manual decision. Never apply a policy to production from this view.

### Paired retrieval validation

A fourth agent action compares top-1 retrieval on fresh queries with a server-selected reranker. Keep raw inputs in browser memory between cost review and approval. Display the scope of external transmission, price, token ceiling and pending receipts. Default to local processing. Expose the parent threshold, document and query counts, model identity, paired changes, statistical uncertainty and latency limits. A follow-up hypothesis becomes a new draft only by explicit action. Never treat a completed run as an adoption decision.

### Multilingual discovery and passage ranking

In the evidence workspace, offer server-local meaning search independently of answer generation. Show the actual path, candidate count or fallback reason. Preserve the document, page and excerpt key across ranking changes. In the agent's search evaluation, show the raw lexical path, incumbent E5 at five and configured depth, and full-corpus hybrid ranks. Distinguish first place, first five and the configured cutoff. Keep additional related papers in a separate disclosure. They never determine adoption or the Lean result. Export aggregates only. Validate on narrow screens and with unavailable local weights.

### Reviewing a hypothesis against the text

Under experiment design, let the researcher inspect and explicitly select up to four saved, available PDF passages or verified citations and table cells. Keep the claim, stance, supporting rationale and limitations together. Keep other drafts intact. A stance records a proposal or deferral and leaves adoption to the researcher. Lean checks only the submitted logical premises and conclusion.

When meaning search is enabled, start local preparation without transmitting any question or document. The query response alone identifies the actual route. In a hybrid benchmark, keep the Korean close-score experiment in its own disclosure. The diagnostic cannot change serving rank, official accuracy, timing or the adoption decision.

### Argument review and traceable retrieval errors

The agent panel has five modes. Let a researcher review the logical consequences of a hypothesis or of recorded benchmark conditions. Always show the boundaries of formal proof, including exact premises, counterexamples and unavailable verification. Persist a verified record only on explicit confirmation. Provide a portable Lean certificate and separate annotated JSON. Separate shortlist coverage from final-ranking errors and require opt-in for row-level diagnoses. Locally reattach only the exact original question file and keep its contents out of exported reports.

## Admin operations

The six destinations in `web-ui/src/components/AdminPage.tsx` share a grouped, collapsible navigation rail and a compact mobile menu. Show one title per view. Keep the period and refresh action beside it and use underlined navigation for sections within a view. Place comparable figures in a single row with dividers. Use the indigo activity chart and quiet white panels from `AdminConsole.css` and `AdminOverviewTab.css`. Show the underlying counts with percentages and make the day inspector available to keyboard and touch users. Open an account’s row before showing role and deletion actions. Keep active navigation, the most recent successful snapshot and the selected KST window legible. Reports retain their light reading surface in both themes. At 320px the menu stays visible and only wide tables scroll sideways. Use native dialogs and explicit confirmation for account changes.

Lead with research activity, data coverage and links to the exact affected section. Keep browser events, account activity, references matched by ID and live model evaluations separate. An empty denominator is unknown. A failed request needs its own retry, and earlier filters must not label an old report. The admin never needs the contents of an individual conversation or a private project to interpret these metrics.

## Public graph research

Applies to `web-ui/src/components/GraphResearch.tsx`, `GraphResearch.css` and the KCI section of the paper detail. The 360px and 1300px evidence views showed that the open composer pushed the held decision and second paper below the fold. Use the existing modal hook, theme colors and reading styles described in **Research workspace**, **Visual language** and **Accessibility**.

- Ask for one public question with the transfer notice and an explicit send button. Keep the conversation private. Switching between a draft and the last submitted result never makes a request. Show the question tied to the result, even if a different draft is pending.
- Keep edit and close in the header while the reader scrolls. At desktop widths, place the question and observed steps beside the evidence. On phones, put the decision and first passage near the top, with the trace available on demand. Support 320px wide and short landscape screens.
- Returning from an edit or failed submission restores filters, expanded passages and reading positions. A successful new query resets them. Discard previous results and pending requests when the active account changes.
- Keep the selected paper and result list usable when graph data, chart loading or rendering fails. Offer a retry for the failed operation without repeating the search. An empty graph does not require a chart runtime.
- Distinguish withheld answers, cited excerpts, papers under consideration, missing sources and partial searches in Korean text. Use amber for review cues, indigo for actions and a quiet neutral reading surface. A cue in an abstract cannot establish an experimental outcome.
- Preserve original rank references when changing order or filtering. Give each quotation one location on screen. Expanding it reveals the exact highlighted passage in context, its Unicode position and any index route. Opening context or selecting a view must not send the question again.
- Group KCI papers by direct and indirect connections. Keep the direction and DOI matching limits explicit. Show a readable title before machine identifiers, preserve each original directed edge and disclose truncation.
- Exercise keyboard return, cancellation, request errors, long Korean and English text, results without citations, mixed evidence and dark and light themes with synthetic responses.

### Learning from explicit feedback

Keep feedback optional and off until the account owner enables it in the search mode menu. Explain which interactions are measured, how to clear them, and that the first list and explicit directions stay fixed. Distinguish an additional link from supporting text. Show candidate ratings only for a newly consented search, with clear pressed states, keyboard access and reversible votes. Failure to store feedback must leave search and links usable. Use the existing research dialog and theme tokens.

### Default search and local follow-up

- In the home and reply composers, offer automatic exploration by default and quick search for the current tab. Deep search is a separate explicit action. Keep the external transfer notice and never prefill a private conversation.
- Publish the primary list first. On a new public search only, inspect up to ten ranked papers against local indexes. The compact follow-up row explains the outcome, with stop and retry controls. Expand it to compare excerpts, their original ranks and new candidates without changing cited numbers or the selected paper.
- Use the Research workspace and Accessibility rules above. Never replay on history, sample, private PDF or account changes. Skip follow-up when the server lacks support. Preserve the primary results on cancellation, delay or failure.

## Paper relationships

Open the answer’s cited papers in mention order before related work. Keep their original rank numbers even in filtered lists. Show partial results on the artifact and use the graph preview only when a cited paper has visible links. When there is no overlap, retain the evidence list and explain how to open the separate graph. A citation opens that paper’s detail even if it has no edges. Export only the bibliography by default, with no questions, notes or automatic publishing.

Use ReadingGraph only in the conversation artifact. Group papers by real links in the visible results. Curves represent similarity, dashed rings mark answer citations and numbers preserve the original search ranks. Explain the method on demand and keep unconnected papers accessible. Keep the map stable while selecting within the same results.

Carry the map’s navy or cool light surface and side margins through the selected paper and reading guide. Use teal for direct connections on the map. Repeat the selection ring next to the paper number. Use fine curves and the map’s teal and violet accents to distinguish the two reading questions. Keep similarity scores secondary and reserve the warm highlight for an active path to the first result. Stack the questions when the panel is too narrow for two readable columns.

Below the selected paper, offer up to two reading questions from directly linked papers. Respect the question and citations belonging to the specific answer. Mark the similarity path to the top search result only when a path exists. Keep comparisons editable and available only for the latest writable results.

## Accessibility
Aim for WCAG 2.2 AA. Provide visible focus, labeled ranks, keyboard tabs, native modal focus containment, Escape and focus restoration. Use text as well as color for incomplete searches. Respect reduced motion.

## Responsive behavior
At 360px, the title clears the history button and only wide tables and code blocks scroll horizontally. Use 44px mobile controls for primary actions. Through 1100px, open materials only on request as a sheet. Above that, leave room for both prose and the graph.

## Interaction states
While streaming, retain the question and respect manual scrolling. Keep stop and retry accessible. Before a search, omit number guidance. Distinguish partial results, unavailable graphs, stopped turns, loading and errors. Never insert a stale rank from another search. Retain user drafts.

## Content voice
Use “연구 자료”, “논문 번호 기준” and concrete actions. Distinguish search results from papers cited in the answer. Avoid estimates or promises of complete coverage.

## Implementation constraints
React, TypeScript and existing CSS only. Preserve SSE, citation numbering, bookmark references and sample sign-in behavior. Test repeated searches, a citation beyond the preview, long tables, keyboard interaction, mobile and both themes.

## Open questions
- Check whether researchers prefer the latest exchange or their last reading position when returning to an unchanged conversation.

## Continuing a research task

- Prefer the latest server conversation on the signed-in home. A past device query opens an editable draft. Treat unavailable history separately from an empty account.
- A saved source is identified by its owned record ID. When readers explicitly add search papers, bind their ranks to the latest completed search turn. Keep quoted numbers inert until selected. Reject stale comparisons and let the reader edit the question. Preserve the distinction between a review reference, a bookmark reference and a numbered search result.
- The graph keeps selected or cited papers with no visible link in a separate set of buttons. A missing edge makes no claim about the relevance of the paper.
- Verify an interrupted reply with the server before resending it. A stopped reply retains its partial text and stays outside subsequent model context. A temporary verification failure leaves the current page available for recovery.
- Preserve library search terms in a bounded, account-scoped in-memory history. Keep those terms out of links and router state. Session drafts for projects and highlight edits remain scoped to the owner and record. Retain the original project revision and offer a copy on conflict.
- For a long PDF quotation, show the length and let the reader choose the excerpt before carrying it into a draft. Include the page reference where available.
- Direct and saved reviews share report, evidence and poster navigation when supported. Distinguish a completed analysis from an unsaved result. Opening a saved result must never start another review.
- Validate the return path with signed-in, expired and read-only examples at desktop and narrow mobile widths. Include browser back, keyboard dismissal, failed saves and distinct accounts in regression coverage.

## Reviewing and sharing evidence

- In a search answer, distinguish records supplied for drafting, abstracts or summaries available, full-text excerpts and papers actually cited. A request for all results uses the current result block, up to 50 papers. Long abstracts may be excerpted. Missing text must remain visible.
- The comparison tab presents two columns. Readers may select two to four papers, keep the first as a reference and change the other column. Each passage is an extract from an abstract with a link back to its context. Missing matches require checking the original. Markdown, BibTeX and RIS exports cover every selected paper.
- A follow-up can preserve a comparison between a saved source and a numbered result. A detached PDF must be selected again. Show the last partially read page explicitly and allow the owner to open that page of extracted text. Never imply the extracted text contains all figures or formulas.
- Protect a draft from double submission and late navigation. Ask before replacing its source to compose a whole-result question. Project prompts allow editing and opt-in inclusion of notes within the 2,000-character limit. Project exports omit notes until explicitly enabled.
- The share dialog defaults to a seven-day snapshot of the report and paper list. Personal notes, highlights and their memos each require an explicit choice. Preview the public projection and reject confirmation if the source changed. A live link must clearly announce that future changes will be visible. Revoking and replacing links invalidates the old snapshot.
- A completed review and an unavailable report are separate states. Retry fetching the report without creating an analysis. Check saved lesson results before offering to run another analysis.
- The admin view distinguishes supplied evidence and citation presence from factual correctness. Never report a routing score as final answer accuracy.

## Research conversations

A project starts with an editable question in the lab. Show the effect of sending before the first submission, especially when it also creates a project. Never copy a project's notes into a prompt automatically. A researcher can insert the current question, edit it, choose discussion or literature search, or let the conversation decide. Continue with the established signed-in thread, numbered results and stop/retry controls. Show the project beside the composer, with an explicit way back to the lab.

Only the reader chooses which search results to save. Show the search scope and distinguish missing abstracts. Opening the research workflow can preselect the just-saved references but must not run it, create a proposal or approve a plan. Keep the question and excerpts out of navigation state, URLs and local storage. Test a new user, an existing project, stale inputs, mobile, and signed-out access.

# Design

## Source of truth
Active, refreshed 2026-12-29. [Product design](docs/DESIGN.md) governs the whole site. This companion covers the research conversation in `web-ui/src/components/conversation/`, its reply composer and the shared paper list. Evidence comes from `data/samples/conversations/`, `app/assistant/turn_runner.py` (latest search and numbered references), `app/assistant/tools.py` (search blocks), and the rendered React views. The examples illustrate workflows, not usage frequencies.

## Brand
Use the site's calm, Korean-first academic voice. Retain the mascot, dark and light palettes, and verifiable links to papers. Avoid implying that viewing a paper changes the assistant's memory.

## Product goals
Readers should encounter their question and the beginning of its answer together, connect each claim to its source and know what “12번” will mean before sending. No changes to model routing, tracking or personal data collection.

## Personas and jobs
A researcher returning to a saved comparison wants to recover the question, inspect an older citation, and ask about one or more papers. A visitor evaluating a public example needs to see how the investigation began.

## Information architecture
- `/c/:id` opens at the latest exchange. `/samples/:slug` starts at the first question, with no writable composer.
- Thread order follows the conversation. Keep the search scope and any incomplete coverage visible, with larger previews and references expandable. Research materials offer a graph, list, review and PDF where available.
- The reply area points to the most recent search. Earlier citations retain their original results even for repeated queries. Use the turn sequence as identity.

## Design principles
Keep the answer in view. Let readers open evidence on demand. Show the exact number the server recognizes, including in the full list. Selecting a paper inspects it. Adding a number to a draft is a separate action and never sends the draft.

## Visual language
Reuse the theme tokens in `web-ui/src/index.css`, indigo actions, Pretendard, 1.75 or greater body line height, fine dividers and a restrained composer. Keep meaningful text visible without hover. Keep motion optional.

## Components
Reuse HomeComposer, HomeSidebar, PaperList and DetailPanel. ConversationPage owns the active search and reading position. ArtifactPanel owns materials navigation. Keep the shared shell in Workspace.css, and scope the thread, evidence panel and map to their own component stylesheets.

## Research workspace
Use the full-height workspace for the home, conversations, public samples, the research library, the report reader and curricula. Pages beside the sidebar that own one task use `.ws-page` with a `.ws-page-top` bar. The classic search route retains its existing navigation. Direct sample links open at the question. Preserve the written question across navigation and login cancellation. Local PDF previews do not upload a file. On small screens use a drawer, keep the sample sign-in action compact and reserve space for analytics consent.

The research library uses the existing /mypage route with library=history, saved or reviews. It is the only list of saved papers: moving topics and deleting happen there in a selection mode. /mypage with a bookmark or review is the reader; without either it goes to the saved list. A saved conversation reopens by id. Starting a new search from previous text requires an explicit send. A review link carries its session id and opens the matching bookmark or review. Pins are local to the account on this device. Tab-scoped reading positions apply only when the last question still matches.

The address decides what is open in /curriculum. Without a course it is a catalogue; with one it shows the outline and papers, plus the paper detail once one is chosen. Below 1240px the detail replaces the papers, and below 860px the outline is a native module picker.

Call these places 내 연구, 저장한 논문, 커리큘럼 and 블로그 everywhere. Open modal dialogs with `useModalDialog` so focus returns to the control that opened them, and never let the second click of a double-click confirm a permanent deletion.

## Admin operations

The six destinations in `web-ui/src/components/AdminPage.tsx` share a grouped, collapsible navigation rail and a compact mobile menu. Show one title per view. Keep the period and refresh action beside it and use underlined navigation for sections within a view. Place comparable figures in a single row with dividers. Use the indigo activity chart and quiet white panels from `AdminConsole.css` and `AdminOverviewTab.css`. Show the underlying counts with percentages and make the day inspector available to keyboard and touch users. Open an account’s row before showing role and deletion actions. Keep active navigation, the most recent successful snapshot and the selected KST window legible. Reports retain their light reading surface in both themes. At 320px the menu stays visible and only wide tables scroll sideways. Use native dialogs and explicit confirmation for account changes.

Lead with research activity, data coverage and links to the exact affected section. Keep browser events, account activity, references matched by ID and live model evaluations separate. An empty denominator is unknown. A failed request needs its own retry, and earlier filters must not label an old report. The admin never needs the contents of an individual conversation or a private project to interpret these metrics.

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

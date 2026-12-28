<p align="center">
  <a href="ui/assets/project-brain.svg"><img src="ui/assets/project-brain.svg" alt="Project Brain logo" width="96" height="96"></a>
</p>

# Project Brain

**Your project's knowledge, connected.**  
An intelligent assistant that understands software projects through their source code, documentation, and code relationships.

[Try the demo](https://ai.isravip.com/) · [Key capabilities](#key-capabilities) · [How it works](#how-it-works) · [Documentation](#documentation)

## Hosted demo branch

This checkout is the permanent `demo` branch, used to build the separately hosted demonstration. It does not automatically deploy or start a hosted service. Approved hosted operators use only the explicit `npm run start:demo` (the existing supervised service invokes `node demo/index.js serve`) and `npm run index:demo` with independent private configuration. Public users should use the online demo link above or install from the default `main` branch for their own project.

## Run a private local workspace

A first working self-hosted entrypoint is available for Node.js 24 on POSIX systems. It starts with one explicitly approved local Git checkout or a local documentation folder (folder mode on Linux), private owner sign-in, full-text and CodeGraph retrieval, citations and persistent chat history, without hosted demo authentication; retrieval requires no paid AI requests.

From a Project Brain `main` checkout, choose one interactive setup command in a private terminal. For a clean Git checkout:

```sh
npm run setup:local
```

For an approved local documentation folder on Linux:

```sh
npm run setup:folder
```

Run only the command for your one source in each new private workspace. It verifies the approved source, installs the pinned browser assets with your permission if needed, creates private owner credentials and configuration, and starts the loopback workspace. Open the printed address, enter the one-time bootstrap key, and choose your own password. Later launches on `main` use the saved private config with `npm start -- /absolute/private/project-brain-runtime/config.json`. The explicit `npm run start:local -- <config>` alias remains available for isolated local regression testing in this checkout. See the [local workspace setup and recovery guide](standalone/README.md).

Use the default `main` branch for a private workspace. The separately hosted online demo is built from the permanent `demo` branch and is not the default local startup path. The default branch contains the private standalone source and shared modules only; the separately hosted implementation and its operator configuration live on the permanent demo branch. See [release staging](tools/release/README.md) for explicit branch selection.

This is a tested Node.js 24/POSIX retrieval-first installer with optional, explicitly configured grounded Chat AI, not full hosted feature parity. Manual Researcher jobs, progress, cancellation, private generated notes and explicitly opt-in scheduled execution have been verified with synthetic provider responses; live-provider acceptance remains separate work. Optional semantic BGE retrieval is available with separately provisioned local services; actual external model/service installation still needs validation. Local indexing (atomic-index baseline PR #57) atomically publishes a verified source revision and retains prior completed snapshots on failed updates, and reuses unchanged full-text rows, unchanged or moved JS/Python syntax descriptors, and compatible local semantic BGE chunk embeddings across revisions. The local folder onboarding suite verifies the actual setup and loopback HTTP search/citations/history, including refused unapproved changes. A stopped, vector-disabled local workspace can be backed up and restored to a new private directory with verified SQLite/index checksums, preserved owner/history and disabled copied dispatch authority. A private source registry can reserve and explicitly index additional approved Git/folder candidates in independent FTS/CodeGraph and explicitly configured local Chroma namespaces, with stable IDs, exact pins and verified source-specific mode proofs. An independently verified candidate can be explicitly activated for password-owner retrieval, Chat, history and eligible source-scoped machine grants. The owner can also define logical project groups using existing source identities, with bounded group retrieval, private history and optional complete-only grounded AI; source/group grants are explicitly distinct. The password-owner Sources page shows approved identities, exact pins, verified index and queue metadata, and supports live two-step registration of local Git checkouts/documentation folders. One existing Researcher worker performs the approved initial index and selected access activation. Fixed pins never advance; optional tracked local named branches advance only on verified committed fast-forwards, with changed-blob/index reuse and prior checkpoint protection. A separate, explicit public GitHub named-branch policy polls the approved HTTPS origin and uses a bounded private bare object store for verified fast-forward updates; it never changes the original checkout. A local checkout anchor is required for registration, along with Linux /usr/bin/git and util-linux prlimit and direct HTTPS access to github.com. Private GitHub, Windows remote polling and URL-only cloning are not supported. Other source management retains explicit stopped-terminal instructions. Private, verified stopped-workspace vector backup/restore is available for supported proven modes; automatic installed-workspace migration, remote multi-user hosting, candidate paid schedules/group Researcher and Windows ACL support remain separate. These local tests do not establish a new hosted release.

## What is Project Brain?

A software project contains far more knowledge than its source files alone. Architecture, technical decisions, API documentation, implementation details, dependencies, and operational procedures are often spread across many files. Finding a relevant document is helpful, but understanding how several parts of a system work together can require hours of reading.

Project Brain brings that knowledge together into one searchable workspace. It indexes approved project material, searches it through three complementary knowledge stores, and uses the combined evidence to answer questions about the project. Rather than simply returning a list of files, it explains the relevant mechanisms and lets you inspect the sources behind its conclusions.

It is designed for developers learning an unfamiliar codebase, architects reviewing how a system is structured, technical leads investigating dependencies, QA engineers exploring behavior, and teams sharing project knowledge. A new engineer can ask where a feature lives and how it works; an experienced engineer can trace a design decision or investigate the responsibilities of several components.

## Key capabilities

### Three complementary knowledge stores

| Knowledge store | What it contributes |
| --- | --- |
| **SQLite FTS5 – full-text search** | Finds exact words, identifiers, configuration names, and relevant text in indexed source files and documentation. |
| **Chroma – semantic search** | Finds related passages by meaning, even when the question uses different wording from the original material. Local embeddings turn text into searchable vectors. |
| **CodeGraph – structural search** | Independently finds files and code symbols, then explores verified relationships between them. This brings relevant implementation evidence that text or semantic search alone may miss. |

Project Brain searches these channels independently, combines and ranks their results, removes duplicates, and reads the relevant source excerpts. The resulting context includes the origin of the evidence, selected code-symbol locations and verified relationships. It supports a single coherent answer based on the combined evidence instead of three separate search-result lists.

### Two answer modes

- **Knowledge retrieval:** Search the three indexes and inspect combined evidence, source paths, excerpts and code relationships without a generative AI request.
- **AI answer:** Ask a configured AI model to explain, summarize, compare or reason about the retrieved evidence in a grounded response. It streams validated sections, cites the source material, and suggests relevant follow-up questions. If the evidence is insufficient, the answer should say so rather than invent project details.

### A conversational project workspace

- Create, revisit, rename, pin, search and delete your own private conversations.
- Choose an answer mode and the level of detail, from a straightforward explanation to engineering details.
- Ask follow-up questions that use recent conversation context together with fresh project evidence.
- Read formatted Markdown and code, copy responses, view Mermaid diagrams, and explore cited files on demand.
- Use contextual **Related questions** and **Quick hints** to continue exploring a project.

### Configuration, administration and project knowledge

- **User profile / System Instructions:** Personal profile, work specialization, preferred level of explanation, and private instructions that guide AI answers across all your chats.
- **AI settings:** Independent Chat and Researcher workload settings, configured provider/model, enable/disable controls, and usage budgets. The current implementation has an OpenAI-compatible model adapter.
- **Sources and indexing:** Inspect the authorized repository, exact indexed revision, index status, and statistics for full-text, vector, and code-graph knowledge stores. The hosted demo uses independently prepared, approved snapshots.
- **Access and administration:** Verified identity, role- and source-scoped access, invitation management, request quotas, read-only guest views, and email notifications. Knowledge stores and embedding services stay private; a guest does not receive other users' conversations, private sources, or administrator records.
- **Researcher:** A separately configured workload for project analysis and knowledge enrichment. It is independent of the interactive Chat workload.

## How it works

1. **Build knowledge:** Read code and documentation from an approved project source. Index its text, compute semantic embeddings, and extract supported code symbols and relationships.
2. **Ask a question:** Verify identity and check source permissions before processing the request.
3. **Retrieve evidence:** Search SQLite FTS5, Chroma and CodeGraph independently, then merge and rank their relevant results.
4. **Assemble context:** Combine verified excerpts and selected graph facts with the question and relevant recent dialogue.
5. **Return an answer:** Either show the unified evidence directly or ask the selected AI model to produce one grounded answer, with citations and related questions.
6. **Continue the conversation:** Save the completed turn in private chat history so the next question can build on it.

[![Project Brain architecture: three independently searched knowledge stores feeding a unified context and one grounded AI answer](docs/images/project-brain-workflow.png)](docs/images/project-brain-workflow.png)

[Read the architecture guide](docs/architecture.md)

## Project Brain in action

The screenshot below shows a real AI-generated answer to a technical question about the public [AI Agent Fabric](https://github.com/ale4ko69/ai-agent-fabric) repository. The expanded **Sources** panel identifies contributions from full-text search, semantic vector search, and CodeGraph. The answer includes evidence that was discovered exclusively by the structural search, as well as contextual follow-up questions.

[![Project Brain chat showing a grounded AI Agent Fabric answer, three-channel source evidence, and related questions](docs/images/project-brain-chat.png)](docs/images/project-brain-chat.png)


## Try the demo

**[Open the Project Brain live demonstration](https://ai.isravip.com/)**

The hosted demonstration lets you explore two public open-source repositories without installing anything: [AI Agent Fabric](https://github.com/ale4ko69/ai-agent-fabric), another project I developed, and [Project Brain](https://github.com/ale4ko69/project-brain) itself. After signing in, use the source selector in the sidebar to choose a repository. Each uses an independently verified, approved snapshot; search, citations and chat history are scoped to the selected source and revision. You can compare the two answer modes and inspect the evidence behind each response.

Access is by invitation rather than open registration:

1. Open the demonstration and click **Request access**.
2. Enter your email address and a short message explaining what you would like to try or learn.
3. Submit your request. It is sent to the project administrator for review.
4. If approved, you receive access by email and sign in using a one-time verification code. Demo access is time-limited, with a daily AI request allowance.

Here are some questions to try with each selected repository:

**AI Agent Fabric**

- How is AI Agent Fabric organized, and what are the responsibilities of its agents?
- Why is Socrates the sole durable writer, and which project files stay local?
- How does the project recover from a failed or repeated task?
- How do its tools, commands, memory and harness fit into the agent workflow?

**Project Brain**

- What do SQLite FTS5, Chroma and CodeGraph each contribute before the answer is written?
- How does Project Brain keep search and citations scoped to an approved source revision?
- How does incremental indexing work when files change?

Try asking about AI Agent Fabric, switch to Project Brain and ask a question about its retrieval architecture, then switch back. Open **Sources** after each answer to compare the evidence. The selector also offers the fixed **Project Brain + AI Agent Fabric** group when both sources are authorized. Choose it explicitly to search both repositories in one bounded retrieval-only answer, with source-qualified evidence and its own conversation history. Selecting a single source does not search the other repository.

## Project status and roadmap

Project Brain has a working hosted demonstration with three-way retrieval, AI answers, chat history, source exploration, access management, and independent workload configuration.

The current hosted demo serves two approved public repositories and their fixed logical group. The verified #188 release established immutable Fabric and per-source fixed-pin verification; #191 has enabled both explicitly approved tracking policies at 60-minute intervals. The first tracked cycle is queued at this review, not a verified source advance. Ordinary safe successors can publish after full proof; changed reviewed Project Brain runtime content requires exact operator review. Consult the [hosted changelog](CHANGELOG.md) for confirmed deployment and actual scan outcomes. Remaining work includes:

- Broader source management, private GitHub remote ingestion and additional deployment platforms (standalone owner-approved multi-source onboarding, grouping and credential-free public GitHub polling are implemented).
- Further changed-file indexing optimization and broader automated workspace upgrade/rollback tooling (verified incremental publication and scoped recovery are implemented).
- Structured knowledge-page promotion and live-provider acceptance (manual jobs, queue/progress, private notes and explicitly opted-in scheduling are tested with synthetic providers).
- Richer cross-language CodeGraph analysis, including additional call and implementation relationships.
- Additional provider adapters and remote MCP transport (local SDK/CLI/MCP and Chrome integration setup are restored with their documented test limits).
- General source rebinding, vector endpoint migration and additional platform support (supported proof-bound stopped-workspace vector backup/restore is documented in the [standalone guide](standalone/README.md)).

The available demo is an opportunity to explore the current product, not a guarantee that every planned capability is already available.

## Documentation

Detailed component and configuration guides are kept in the [documentation directory](docs/README.md).

| Guide | Description |
| --- | --- |
| [Architecture](docs/architecture.md) | System map, source lifecycle, shared dispatcher, search, groups, data and release boundaries |
| [Chat and source exploration](docs/chat.md) | Answer modes, conversation context, streaming and citations |
| [Knowledge stores and retrieval](docs/knowledge.md) | Full-text, semantic and CodeGraph retrieval |
| [Researcher and repository lifecycle](docs/researcher.md) | Project sources, indexing, and research workflows |
| [Models and workloads](docs/models.md) | Chat and Researcher model settings |
| [Authentication and access](docs/access.md) | Identity, permissions, roles and guest access |
| [Administration and statistics](docs/administration.md) | Project administration and observability |
| [Installation and operations](docs/operations.md) | Deployment requirements and operational status |
| [Release staging](tools/release/README.md) | Branch-verified production and demo source artifacts |
| [Development restoration specification](docs/development-restoration.md) | Accepted requirements, architecture decisions, and verification criteria |
| [Configuration](docs/configuration.md) | Environment settings and their purpose |
| [Third-party notices](docs/third-party.md) | Bundled libraries, runtime components and licenses |

## Author

Created by **Alexey Kagansky** - [Connect on LinkedIn](https://www.linkedin.com/in/alexey-kagansky-047143178/).

## License

Project Brain's own code approved for distribution is offered under the [MIT License](LICENSE). Third-party components retain their respective licenses and copyright notices; see [Third-party notices](docs/third-party.md). The MIT License does not cover retained historical material or other third-party code for which distribution rights have not been verified.

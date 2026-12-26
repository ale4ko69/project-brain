# Model configuration

Chat and Researcher are independent workload roles with independent identity assignments, enabled state, provider/model configuration, usage ledger, and quotas. A deployment can explicitly select the same authorized credential for both roles without sharing their usage accounting. The current demonstration uses one direct OpenAI-compatible adapter, with the OpenAI provider as configured service. Model selection is limited to administrator-approved choices. No automatic provider fallback or second billable call for related questions is required.

The adapter bounds request size, output tokens, concurrency and budgets; model calls require a valid current authorization and source. Unavailable provider or exhausted quota can lead to an explicitly labeled evidence-only result, never a silent paid fallback. Personal provider connections and additional adapters/CLI sessions are future capabilities; they are not enabled in the current demonstration.

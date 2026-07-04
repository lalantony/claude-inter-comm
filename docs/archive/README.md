# Design-phase archive

These documents are the **original design-phase artifacts** (research, full architecture rationale with 14 ADRs, and the pre-implementation engineering guide). They are kept verbatim for provenance — they explain *why* the system is shaped the way it is, including the alternatives that were rejected and the evidence behind each decision.

For the current, streamlined documentation, start at [docs/ARCHITECTURE.md](../ARCHITECTURE.md).

| Doc | What it was |
|---|---|
| [DESIGN.md](DESIGN.md) | Full architecture & ADRs (v0.3, pre-implementation) |
| [IMPLEMENTATION.md](IMPLEMENTATION.md) | Cross-platform engineering handbook, packaging, testing/CD plan |
| [RESEARCH.md](RESEARCH.md) | Prior art, standards survey, POC evidence, build-vs-buy verdict |

Where the archive and the code disagree, **the code and docs/ARCHITECTURE.md win** — some details evolved during implementation (e.g. plugin tool namespacing, reply-to-exited-sender resolution).

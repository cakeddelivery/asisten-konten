# AsKO website design

Source of truth: user-provided AsKO PRD v1.1, 24 November 2026.

Build an Indonesian responsive marketing website and interactive member workspace with Next.js App Router and TypeScript. Visual direction chosen by implementer: warm off-white, charcoal, lime, restrained orange, oversized editorial headings, a content-studio composition, compact dashboard controls. No fabricated social proof.

Marketing includes hero, workflow, four personas, agent team, pricing with exact PRD limits, FAQ and footer. Member routes cover overview, content, briefing, schedule, virtual office, affiliate, pricing and account settings. Admin preview illustrates billing SLA and access reason requirements.

Because no database, official TikTok/Flow API contracts, bank details or provider credentials are supplied, external operations are unavailable and explicitly described. An opt-in demo workspace persists nonsensitive example content in localStorage. It must never store passwords, tokens, payment proof, or provider credentials. Authentication screens do not pretend to authenticate real accounts. Checkout shows package selection but cannot create real payments or activate subscriptions.

All demo content and metrics are labeled as examples. New briefing validation enforces persona CTA, complete briefing fields, and quota. Demo pipeline produces a storyboard, not a generated video. Schedule saves a local schedule, never claims TikTok publishing. Agent office is read-only. Plans live in one source, UI copy has a separate Indonesian locale file. Keyboard access, focus, reduced motion and mobile layouts required.

Approaches considered: marketing-only site omits requested workflows; a connected production SaaS requires missing services; selected approach is a complete navigable website plus explicitly labeled local workflow demo with a documented integration boundary.

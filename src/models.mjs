// The five contestants. Release dates are manually specified and compared
// against the June 10, 2026 cutoff to compute the honesty badge:
//   released on/before cutoff  -> "pre-event model"
//   released after cutoff      -> "web-locked only" (weights may contain later info)
// releaseDate: null means unverified; treated as "web-locked only" (worst case).

export const CUTOFF = "2026-06-10";

export const MODELS = [
  {
    key: "fable",
    displayName: "Claude Fable 5",
    provider: "Anthropic",
    adapter: "claude",
    modelId: "claude-fable-5",
    releaseDate: "2026-06-09", // anthropic.com/news/claude-fable-5-mythos-5
  },
  {
    key: "opus",
    displayName: "Claude Opus 4.8",
    provider: "Anthropic",
    adapter: "claude",
    modelId: "claude-opus-4-8",
    releaseDate: "2026-05-28", // Anthropic release, 42 days after Opus 4.7
  },
  {
    key: "gpt",
    displayName: "GPT-5.6 Sol",
    provider: "OpenAI",
    adapter: "codex",
    modelId: "gpt-5.6-sol",
    releaseDate: "2026-07-09", // public release (limited preview 2026-06-26) — post-event
  },
  {
    key: "qwen",
    displayName: "Qwen3.8 Max",
    provider: "Alibaba",
    adapter: "ext",
    ext: "qwen",
    modelId: "qwen3.8-max-preview",
    releaseDate: "2026-07-19", // WAIC Shanghai preview — post-event
  },
  {
    key: "minimax",
    displayName: "MiniMax M3",
    provider: "MiniMax",
    adapter: "ext",
    ext: "minimax",
    modelId: "MiniMax-M3[1m]",
    releaseDate: "2026-06-01", // MiniMax launch; weights on HF by 2026-06-07
  },
];

export function badgeFor(releaseDate) {
  if (!releaseDate) return { badge: "web-locked only", note: "release date unverified; treated as post-cutoff" };
  return Date.parse(releaseDate) <= Date.parse(CUTOFF + "T23:59:59Z")
    ? { badge: "pre-event model", note: "model released before the tournament began" }
    : { badge: "web-locked only", note: "model released after the cutoff; weights may contain later information. Web access alone was restricted." };
}

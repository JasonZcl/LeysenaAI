namespace LeysenaAI;

internal static partial class ModelAvailability
{
    // Exact API shutdown IDs, not ChatGPT retirement notices or feature-only deprecations.
    // https://developers.openai.com/api/docs/deprecations (checked 2026-12-16)
    private static void AddOpenAi(Action<string, string, string[]> add)
    {
        add("openai", "2023-03-23", ["code-davinci-001", "code-cushman-002", "code-cushman-001"]);
        add("openai", "2024-01-04", ["text-ada-001", "text-babbage-001", "text-curie-001", "text-davinci-001",
            "text-davinci-002", "text-davinci-003", "ada", "babbage", "curie", "davinci", "code-davinci-002",
            "text-davinci-edit-001", "code-davinci-edit-001", "text-similarity-ada-001", "text-search-ada-doc-001",
            "text-search-ada-query-001", "code-search-ada-code-001", "code-search-ada-text-001", "text-similarity-babbage-001",
            "text-search-babbage-doc-001", "text-search-babbage-query-001", "code-search-babbage-code-001",
            "code-search-babbage-text-001", "text-similarity-curie-001", "text-search-curie-doc-001", "text-search-curie-query-001",
            "text-similarity-davinci-001", "text-search-davinci-doc-001", "text-search-davinci-query-001"]);
        add("openai", "2024-09-13", ["gpt-3.5-turbo-0301", "gpt-3.5-turbo-0613", "gpt-3.5-turbo-16k-0613"]);
        add("openai", "2024-12-06", ["gpt-4-vision-preview", "gpt-4-1106-vision-preview"]);
        add("openai", "2025-06-06", ["gpt-4-32k", "gpt-4-32k-0613", "gpt-4-32k-0314"]);
        add("openai", "2025-07-14", ["gpt-4.5-preview"]);
        add("openai", "2025-07-28", ["o1-preview"]);
        add("openai", "2025-10-10", ["gpt-4o-audio-preview-2024-10-01", "gpt-4o-realtime-preview-2024-10-01"]);
        add("openai", "2025-10-27", ["o1-mini", "text-moderation-007", "text-moderation-stable", "text-moderation-latest"]);
        add("openai", "2026-02-12", ["codex-mini-latest"]);
        add("openai", "2026-02-17", ["chatgpt-4o-latest"]);
        add("openai", "2026-03-26", ["gpt-4-0314", "gpt-4-0125-preview", "gpt-4-turbo-preview", "gpt-4-turbo-preview-completions"]);
        add("openai", "2026-05-07", ["gpt-4o-realtime-preview", "gpt-4o-realtime-preview-2025-06-03",
            "gpt-4o-realtime-preview-2024-12-17", "gpt-4o-mini-realtime-preview", "gpt-4o-audio-preview", "gpt-4o-mini-audio-preview"]);
        add("openai", "2026-05-12", ["dall-e-2", "dall-e-3"]);
        add("openai", "2026-07-23", ["computer-use-preview-2025-03-11", "computer-use-preview", "gpt-4o-mini-search-preview-2025-03-11",
            "gpt-4o-search-preview-2025-03-11", "gpt-5-chat-latest", "gpt-5-codex", "gpt-5.1-chat-latest", "gpt-5.1-codex",
            "gpt-5.1-codex-max", "gpt-5.1-codex-mini", "gpt-5.2-codex", "gpt-audio-mini-2025-10-06", "gpt-realtime-mini-2025-10-06",
            "o3-deep-research-2025-06-26", "o3-deep-research", "o4-mini-deep-research-2025-06-26", "o4-mini-deep-research"]);
        add("openai", "2026-08-10", ["gpt-5.2-chat-latest", "gpt-5.3-chat-latest"]);
        add("openai", "2026-09-24", ["sora-2", "sora-2-pro", "sora-2-2025-10-06", "sora-2-2025-12-08", "sora-2-pro-2025-10-06"]);
        add("openai", "2026-09-28", ["gpt-3.5-turbo-instruct", "babbage-002", "davinci-002", "gpt-3.5-turbo-1106"]);
        add("openai", "2026-10-01", ["gpt-5.4-cyber"]);
        add("openai", "2026-10-23", ["gpt-3.5-turbo-0125", "gpt-3.5-turbo", "gpt-3.5-turbo-completions",
            "gpt-4-0613", "gpt-4", "gpt-4-0613-completions", "gpt-4-completions", "gpt-4-1106-preview", "gpt-4-turbo",
            "gpt-4-turbo-2024-04-09", "gpt-4-turbo-completions", "gpt-4.1-nano", "gpt-4.1-nano-2025-04-14", "gpt-4o-2024-05-13",
            "gpt-image-1", "o1-2024-12-17", "o1", "o1-pro-2025-03-19", "o1-pro", "o3-mini-2025-01-31", "o3-mini",
            "ft-o4-mini-2025-04-16", "o4-mini-2025-04-16", "o4-mini"]);
        add("openai", "2026-12-01", ["gpt-image-1-mini", "gpt-image-1.5", "gpt-image-1.5-2025-12-16", "chatgpt-image-latest"]);
        add("openai", "2026-12-11", ["gpt-5", "gpt-5-2025-08-07", "gpt-5-mini", "gpt-5-mini-2025-08-07",
            "gpt-5-nano", "gpt-5-nano-2025-08-07", "gpt-5-pro", "gpt-5-pro-2025-10-06", "o3", "o3-2025-04-16", "o3-pro", "o3-pro-2025-06-10"]);
        add("openai", "2027-01-06", ["tts-1", "tts-1-hd", "gpt-4o-mini-tts", "gpt-4o-mini-tts-2025-03-20", "gpt-4o-mini-tts-2025-12-15"]);
        add("openai", "2027-01-14", ["gpt-4o", "gpt-4o-2024-08-06", "gpt-4o-2024-11-20", "gpt-4o-mini", "gpt-4o-mini-2024-07-18",
            "gpt-4.1", "gpt-4.1-2025-04-14", "gpt-4.1-mini", "gpt-4.1-mini-2025-04-14"]);
        add("openai", "2027-01-20", ["gpt-realtime", "gpt-realtime-2025-08-28", "gpt-audio", "gpt-audio-2025-08-28",
            "gpt-4o-audio", "gpt-4o-realtime", "gpt-realtime-mini", "gpt-realtime-mini-2025-12-15", "gpt-audio-mini",
            "gpt-audio-mini-2025-12-15", "gpt-4o-mini-realtime", "gpt-4o-mini-audio", "gpt-4o-mini-transcribe-2025-03-20"]);
        add("openai", "2027-02-01", ["gpt-5.5-cyber-preview"]);
        add("openai", "2027-02-10", ["gpt-image-2", "gpt-image-2-2026-04-21"]);
        add("openai", "2027-02-26", ["whisper-1", "gpt-4o-transcribe", "gpt-4o-mini-transcribe",
            "gpt-4o-mini-transcribe-2025-12-15", "gpt-4o-transcribe-diarize"]);
        add("openai", "2027-04-01", ["gpt-5.3-codex", "gpt-5.4-nano", "gpt-5.4-nano-2026-03-17", "gpt-5.1", "gpt-5.1-2025-11-13"]);
        add("openai", "2027-06-01", ["gpt-realtime-2", "gpt-live-1"]);
    }
}

namespace LeysenaAI;

internal static partial class ModelAvailability
{
    private static void AddGrokMistral(Action<string, string, string[]> add)
    {
        // Generic "-latest" aliases may continue to point at a supported replacement.
        // https://docs.mistral.ai/models#deprecated--retired-models
        add("mistral", "2025-03-30", ["open-mixtral-8x7b", "open-mixtral-8x22b", "open-mistral-7b",
            "mistral-large-2407"]);
        add("mistral", "2025-06-06", ["open-codestral-mamba"]);
        add("mistral", "2025-06-16", ["codestral-2405", "mistral-medium-2312", "mistral-small-2402",
            "mistral-large-2402"]);
        add("mistral", "2025-09-30", ["mistral-saba-2502"]);
        add("mistral", "2025-11-30", ["mistral-small-2409", "codestral-2501", "mistral-small-2501",
            "mistral-small-2503", "devstral-small-2505", "magistral-medium-2506", "magistral-small-2506",
            "magistral-medium-2507", "magistral-small-2507"]);
        add("mistral", "2025-12-31", ["pixtral-12b-2409", "ministral-3b-2410", "ministral-8b-2410",
            "mistral-ocr-2503"]);
        add("mistral", "2026-03-31", ["labs-devstral-small-2512"]);
        add("mistral", "2026-04-30", ["labs-mistral-small-creative"]);
        add("mistral", "2026-05-31", ["pixtral-large-2411", "mistral-large-2411", "mistral-ocr-2505",
            "devstral-medium-2507", "devstral-small-2507", "voxtral-mini-2507"]);
        add("mistral", "2026-06-30", ["labs-leanstral-2603", "mistral-moderation-2411"]);
        add("mistral", "2026-07-31", ["open-mistral-nemo-2407", "open-mistral-nemo", "magistral-medium-2509",
            "devstral-2512", "mistral-small-2506", "magistral-small-2509"]);
        add("mistral", "2026-08-31", ["mistral-medium-2505", "mistral-medium-2508"]);
        add("mistral", "2026-09-30", ["mistral-ocr-4-0", "labs-leanstral-1-5"]);
        add("mistral", "2026-10-31", ["zai-glm-5-2", "glm-5-2"]);
        add("mistral", "2026-12-31", ["codestral-2508", "codestral-latest"]);
        add("mistral", "2027-04-30", ["mistral-large-2512", "voxtral-mini-2602",
            "voxtral-mini-transcribe-realtime-2602", "voxtral-mini-tts-2603", "mistral-medium-3-5"]);

        // xAI retired the underlying models and redirects these slugs to different models.
        // https://docs.grok.com/developers/migration/may-15-retirement
        add("grok", "2026-05-15", ["grok-4-1-fast-reasoning", "grok-4-1-fast-non-reasoning", "grok-4-fast-reasoning",
            "grok-4-fast-non-reasoning", "grok-4-0709", "grok-code-fast-1", "grok-3", "grok-imagine-image-pro"]);
        add("grok", "2026-11-02", ["grok-imagine-image-quality"]);
    }
}

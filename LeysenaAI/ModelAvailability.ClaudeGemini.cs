namespace LeysenaAI;

internal static partial class ModelAvailability
{
    private static void AddClaudeGemini(Action<string, string, string[]> add)
    {
        // Anthropic-operated Claude API. Partner-managed deployments have separate lifecycles.
        // https://platform.claude.com/docs/en/about-claude/model-deprecations
        // Historical aliases: https://github.com/anthropics/anthropic-sdk-python/blob/v0.69.0/src/anthropic/types/model.py
        add("claude", "2024-11-06", [
            "claude-1.0", "claude-1.1", "claude-1.2", "claude-1.3",
            "claude-instant-1.0", "claude-instant-1.1", "claude-instant-1.2"
        ]);
        add("claude", "2025-07-21", ["claude-2.0", "claude-2.1", "claude-3-sonnet-20240229"]);
        add("claude", "2025-10-28", ["claude-3-5-sonnet-20240620", "claude-3-5-sonnet-20241022", "claude-3-5-sonnet-latest"]);
        add("claude", "2026-01-05", ["claude-3-opus-20240229", "claude-3-opus-latest"]);
        add("claude", "2026-02-19", [
            "claude-3-5-haiku-20241022", "claude-3-5-haiku-latest",
            "claude-3-7-sonnet-20250219", "claude-3-7-sonnet-latest"
        ]);
        add("claude", "2026-04-20", ["claude-3-haiku-20240307"]);
        add("claude", "2026-06-15", [
            "claude-opus-4-20250514", "claude-4-opus-20250514", "claude-opus-4-0",
            "claude-sonnet-4-20250514", "claude-4-sonnet-20250514", "claude-sonnet-4-0"
        ]);
        add("claude", "2026-08-05", ["claude-opus-4-1-20250805"]);
        add("claude", "2026-11-30", ["claude-sonnet-4-5-20250929", "claude-sonnet-4-5"]);
        add("claude", "2027-01-22", ["claude-opus-4-5-20251101", "claude-opus-4-5"]);

        // Gemini Developer API. Keep aliases which Google still offers via automatic routing.
        // New projects cannot use gemini-4-argon after the migration to Carbon.
        // https://aistudio.google.com/docs/deprecations
        // https://aistudio.google.com/docs/changelog#09-29-2025
        // https://aistudio.google.com/docs/changelog#03-09-2026
        add("gemini", "2026-12-15", ["gemini-4-argon"]);
        add("gemini", "2025-06-26", ["gemini-2.5-pro-exp-03-25"]);
        add("gemini", "2025-09-29", ["gemini-1.5-pro", "gemini-1.5-flash", "gemini-1.5-flash-8b"]);
        add("gemini", "2025-11-18", ["gemini-2.5-flash-lite-preview-06-17", "gemini-2.5-flash-preview-05-20"]);
        add("gemini", "2025-12-02", [
            "gemini-2.0-flash-thinking-exp", "gemini-2.0-flash-thinking-exp-01-21", "gemini-2.0-flash-thinking-exp-1219",
            "gemini-2.5-pro-preview-03-25", "gemini-2.5-pro-preview-05-06", "gemini-2.5-pro-preview-06-05"
        ]);
        add("gemini", "2025-12-09", [
            "gemini-2.0-flash-lite-preview", "gemini-2.0-flash-lite-preview-02-05",
            "gemini-2.0-flash-exp", "gemini-2.0-pro-exp", "gemini-2.0-pro-exp-02-05"
        ]);
        add("gemini", "2026-02-17", ["gemini-2.5-flash-preview-09-2025", "gemini-2.5-flash-preview-09-25"]);
        add("gemini", "2026-03-31", ["gemini-2.5-flash-lite-preview-09-2025"]);
        add("gemini", "2026-05-25", ["gemini-3.1-flash-lite-preview"]);
        add("gemini", "2026-06-01", [
            "gemini-2.0-flash", "gemini-2.0-flash-001", "gemini-2.0-flash-lite", "gemini-2.0-flash-lite-001"
        ]);
        add("gemini", "2026-07-28", ["gemini-2.5-computer-use-preview-10-2025"]);

        // Other Gemini API endpoints can also be returned by models.list.
        // https://aistudio.google.com/docs/deprecations#live-api-deprecated-models
        // https://aistudio.google.com/docs/changelog#10-20-2025
        add("gemini", "2025-10-20", ["gemini-2.5-flash-preview-native-audio-dialog", "gemini-2.5-flash-exp-native-audio-thinking-dialog"]);
        add("gemini", "2025-12-09", ["gemini-2.0-flash-live-001", "gemini-live-2.5-flash-preview"]);
        add("gemini", "2026-12-15", ["lyria-realtime-exp"]);

        // https://aistudio.google.com/docs/deprecations#embedding-deprecated-models
        add("gemini", "2025-10-30", ["embedding-001", "embedding-gecko-001", "gemini-embedding-exp", "gemini-embedding-exp-03-07"]);
        add("gemini", "2026-01-14", ["text-embedding-004"]);

        // https://aistudio.google.com/docs/deprecations#nano-banana-deprecated-models
        // https://aistudio.google.com/docs/deprecations#imagen-deprecated-models
        // https://aistudio.google.com/docs/changelog#11-11-2025
        add("gemini", "2025-11-10", ["imagen-3.0-generate-002"]);
        add("gemini", "2025-11-14", ["gemini-2.0-flash-exp-image-generation", "gemini-2.0-flash-preview-image-generation"]);
        add("gemini", "2026-01-15", ["gemini-2.5-flash-image-preview"]);
        add("gemini", "2026-02-17", ["imagen-4.0-generate-preview-06-06", "imagen-4.0-ultra-generate-preview-06-06"]);
        add("gemini", "2026-06-25", ["gemini-3.1-flash-image-preview", "gemini-3-pro-image-preview"]);
        add("gemini", "2026-08-17", ["imagen-4.0-generate-001", "imagen-4.0-ultra-generate-001", "imagen-4.0-fast-generate-001"]);

        // https://aistudio.google.com/docs/deprecations#veo-deprecated-models
        // https://aistudio.google.com/docs/deprecations#gemini-omni-flash-deprecated-models
        // https://aistudio.google.com/docs/deprecations#robotics-deprecated-models
        add("gemini", "2025-11-12", ["veo-3.0-generate-preview", "veo-3.0-fast-generate-preview"]);
        add("gemini", "2026-04-30", ["gemini-robotics-er-1.5-preview"]);
        add("gemini", "2026-06-30", ["veo-2.0-generate-001", "veo-3.0-generate-001", "veo-3.0-fast-generate-001"]);
        add("gemini", "2026-08-31", ["gemini-robotics-er-1.6-preview"]);
        add("gemini", "2026-10-22", [
            "veo-3.1-lite-generate-preview", "veo-3.1-generate-preview", "veo-3.1-fast-generate-preview", "gemini-omni-flash-preview"
        ]);
    }
}

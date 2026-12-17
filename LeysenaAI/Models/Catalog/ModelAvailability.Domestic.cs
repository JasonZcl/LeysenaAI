namespace LeysenaAI;

internal static partial class ModelAvailability
{
    private static void AddDomestic(Action<string, string, string[]> add)
    {
        // https://api-docs.deepseek.com/zh-cn/updates/
        add("deepseek", "2026-07-24", ["deepseek-chat", "deepseek-reasoner"]);

        // Bailian also hosts third-party models. These dates only apply to its own endpoints.
        // https://help.aliyun.com/zh/model-studio/model-depreciation
        add("qwen", "2024-07-22", ["qwen-max-1201"]);
        add("qwen", "2025-05-08",
        [
            "qwen-1.8b-chat", "qwen-1.8b-longcontext-chat", "qwen-14b-chat", "qwen-72b-chat", "qwen-7b-chat",
            "qwen-max-2024-01-07", "qwen-plus-2024-02-06", "qwen-plus-2024-06-24", "qwen-turbo-2024-02-06",
            "qwen-vl-max-2024-02-01", "qwen2-math-1.5b-instruct", "qwen2-math-72b-instruct",
            "qwen2-math-7b-instruct"
        ]);
        add("qwen", "2025-07-30", ["qwen-vl-plus-2023-12-01"]);
        add("qwen", "2026-01-30",
        [
            "qwen-max-2024-04-03", "qwen-plus-2024-07-23", "qwen-plus-2024-08-06", "qwen-plus-2024-09-19",
            "qwen-plus-2024-11-25", "qwen-plus-2024-11-27", "qwen-turbo-2024-06-24", "qwen-turbo-2024-09-19",
            "qwen-vl-max-2024-08-09", "qwen-vl-max-2024-10-30", "qwen-vl-plus-2024-08-09"
        ]);
        add("qwen", "2026-03-30",
        [
            "qwen-vl-chat-v1", "qwen-vl-v1", "qwen1.5-0.5b-chat", "qwen1.5-1.8b-chat", "qwen1.5-110b-chat",
            "qwen1.5-14b-chat", "qwen1.5-32b-chat", "qwen1.5-72b-chat", "qwen1.5-7b-chat", "qwen2-0.5b-instruct",
            "qwen2-1.5b-instruct", "qwen2-57b-a14b-instruct", "qwen2-72b-instruct", "qwen2-7b-instruct",
            "qwen2-vl-2b-instruct", "qwen2-vl-72b-instruct", "qwen2-vl-7b-instruct"
        ]);
        add("qwen", "2026-05-13",
        [
            "qvq-72b-preview", "qvq-max-2025-03-25", "qvq-max-2025-05-15", "qvq-max-latest", "qvq-plus-2025-05-15",
            "qvq-plus-latest", "qwen-coder-plus-2024-11-06", "qwen-coder-plus-latest", "qwen-coder-turbo-0919",
            "qwen-coder-turbo-latest", "qwen-math-turbo-0919", "qwen-math-turbo-latest", "qwen-max-0428",
            "qwen-max-0919", "qwen-max-2025-01-25", "qwen-max-latest", "qwen-turbo-1101", "qwen-turbo-2024-11-01",
            "qwen-turbo-2025-02-11", "qwen-turbo-2025-04-28", "qwen-turbo-2025-07-15", "qwen-turbo-latest",
            "qwen-vl-max-1119", "qwen-vl-max-1230", "qwen-vl-max-2025-01-25", "qwen-vl-max-2025-04-02",
            "qwen-vl-max-2025-04-08", "qwen-vl-max-2025-08-13", "qwen-vl-max-latest", "qwen-vl-plus-0102",
            "qwen-vl-plus-2025-01-25", "qwen-vl-plus-2025-05-07", "qwen-vl-plus-2025-07-10",
            "qwen-vl-plus-2025-08-15", "qwen-vl-plus-latest", "qwen2.5-0.5b-instruct", "qwen2.5-1.5b-instruct",
            "qwen2.5-14b-instruct", "qwen2.5-14b-instruct-1m", "qwen2.5-32b-instruct", "qwen2.5-3b-instruct",
            "qwen2.5-72b-instruct", "qwen2.5-7b-instruct", "qwen2.5-7b-instruct-1m", "qwen2.5-coder-0.5b-instruct",
            "qwen2.5-coder-1.5b-instruct", "qwen2.5-coder-14b-instruct", "qwen2.5-coder-32b-instruct",
            "qwen2.5-coder-3b-instruct", "qwen2.5-coder-7b-instruct", "qwen2.5-math-1.5b-instruct",
            "qwen2.5-math-72b-instruct", "qwen2.5-math-7b-instruct", "qwen2.5-vl-32b-instruct",
            "qwen2.5-vl-3b-instruct", "qwen2.5-vl-72b-instruct", "qwen2.5-vl-7b-instruct", "qwen3-0.6b",
            "qwen3-1.7b", "qwen3-4b", "qwq-32b", "qwq-32b-preview", "qwq-plus-2025-03-05", "qwq-plus-latest"
        ]);
        add("qwen", "2026-10-10",
        [
            "codeqwen1.5-7b-chat", "deepseek-r1", "deepseek-r1-0528", "deepseek-r1-distill-qwen-14b",
            "deepseek-r1-distill-qwen-32b", "deepseek-r1-distill-qwen-7b", "deepseek-v3", "deepseek-v3.1",
            "deepseek-v3.2", "deepseek-v3.2-exp", "deepseek-v4-flash", "glm-4.5", "glm-4.5-air", "glm-4.6",
            "glm-4.7", "kimi-k2-thinking", "MiniMax-M2.1", "qvq-max", "qvq-plus", "qwen-coder-plus",
            "qwen-coder-turbo", "qwen-long-2025-01-25", "qwen-long-latest", "qwen-math-plus",
            "qwen-math-plus-0816", "qwen-math-plus-0919", "qwen-math-plus-latest", "qwen-math-turbo",
            "qwen-plus-0112", "qwen-plus-1220", "qwen-plus-2025-07-28", "qwen-plus-2025-09-11", "qwen-turbo",
            "qwen-turbo-realtime", "qwen-vl-max", "qwen-vl-plus", "qwen3-14b", "qwen3-235b-a22b",
            "qwen3-235b-a22b-instruct-2507", "qwen3-235b-a22b-thinking-2507", "qwen3-30b-a3b",
            "qwen3-30b-a3b-instruct-2507", "qwen3-30b-a3b-thinking-2507", "qwen3-32b", "qwen3-8b",
            "qwen3-coder-30b-a3b-instruct", "qwen3-coder-480b-a35b-instruct", "qwen3-coder-next",
            "qwen3-coder-plus", "qwen3-coder-plus-2025-07-22", "qwen3-coder-plus-2025-09-23", "qwen3-max",
            "qwen3-max-2025-09-23", "qwen3-max-2026-01-23", "qwen3-max-preview", "qwen3-next-80b-a3b-instruct",
            "qwen3-next-80b-a3b-thinking", "qwen3-vl-235b-a22b-instruct", "qwen3-vl-235b-a22b-thinking",
            "qwen3-vl-30b-a3b-instruct", "qwen3-vl-30b-a3b-thinking", "qwen3-vl-32b-instruct",
            "qwen3-vl-32b-thinking", "qwen3-vl-8b-instruct", "qwen3-vl-8b-thinking", "qwen3-vl-flash",
            "qwen3-vl-flash-2025-10-15", "qwen3-vl-flash-2026-01-22", "qwen3-vl-plus-2025-09-23",
            "qwen3-vl-plus-2025-12-19", "qwen3.6-max-preview", "qwq-plus"
        ]);

        // Use the Ark EOS date, not the end of new subscriptions (EOM).
        // https://docs.volcengine.com/docs/ark/model-deprecation-notice?lang=zh
        add("doubao", "2026-05-11",
        [
            "deepseek-r1-250528", "deepseek-v3-1-terminus", "deepseek-v3-250324",
            "doubao-1-5-pro-32k-character-250228", "doubao-seed-1-6-lite-251015", "doubao-seed-1-8-251215"
        ]);
        add("doubao", "2026-07-30", ["deepseek-v3-2-251201"]);
        add("doubao", "2026-09-21",
        [
            "deepseek-v4-flash-260425", "doubao-1-5-lite-32k-250115", "doubao-1-5-pro-32k-250115",
            "doubao-1-5-pro-32k-character-250715", "doubao-1-5-vision-pro-32k-250115", "doubao-seed-1-6-250615",
            "doubao-seed-1-6-251015", "doubao-seed-1-6-flash-250615", "doubao-seed-1-6-flash-250828",
            "doubao-seed-1-6-vision-250815", "doubao-seed-1-8-251228", "doubao-seed-code-preview-251028"
        ]);
        add("doubao", "2026-10-22", ["doubao-seed-2-0-lite-260215", "doubao-seed-2-0-mini-260215"]);
        add("doubao", "2026-11-24", ["doubao-seed-2-0-code-preview-260215"]);

        // https://cloud.tencent.com/document/product/1729/131925
        // https://cloud.tencent.com/announce/detail/2301
        add("hunyuan", "2026-06-22",
        [
            "deepsearch", "hunyuan", "hunyuan-2.0-instruct-20251111", "hunyuan-2.0-thinking-20251109",
            "hunyuan-2.0-thinking-dev-20251012", "hunyuan-code", "hunyuan-customized", "hunyuan-funcall",
            "hunyuan-large", "hunyuan-large-longcontext", "hunyuan-large-role", "hunyuan-large-role-20250822",
            "hunyuan-large-role-latest", "hunyuan-large-role-plus", "hunyuan-lite", "hunyuan-pro", "hunyuan-role",
            "hunyuan-role-plus", "hunyuan-standard", "hunyuan-standard-256K", "hunyuan-standard-32K",
            "hunyuan-t1-20250321", "hunyuan-t1-20250403", "hunyuan-t1-20250521", "hunyuan-t1-20250529",
            "hunyuan-t1-20250711", "hunyuan-t1-20250822", "hunyuan-t1-dev-20250822", "hunyuan-t1-latest",
            "hunyuan-translation-preview", "hunyuan-turbo", "hunyuan-turbo-20241120", "hunyuan-turbo-20241223",
            "hunyuan-turbo-customized", "hunyuan-turbo-latest", "hunyuan-turbos-20250226",
            "hunyuan-turbos-20250313", "hunyuan-turbos-20250416", "hunyuan-turbos-20250515",
            "hunyuan-turbos-20250604", "hunyuan-turbos-20250716", "hunyuan-turbos-20250926",
            "hunyuan-turbos-customized", "hunyuan-turbos-latest", "hunyuan-turbos-longtext-128k-20250325",
            "hunyuan-turbos-role-20251114"
        ]);
        // https://cloud.tencent.com/announce/detail/2391
        add("hunyuan", "2026-08-31", ["hy3-preview"]);
        // https://cloud.tencent.com/document/product/1823/130051
        add("hunyuan", "2026-12-07", ["hy4-preview"]);
        // https://cloud.tencent.com/announce/detail/2602
        add("hunyuan", "2026-12-30",
        [
            "hunyuan-role-latest", "hunyuan-t1-vision-20250916", "hy-role", "hy-vision-2.0-instruct", "hy3"
        ]);

        // https://docs.siliconflow.cn/docs/release-notes/overview
        add("siliconflow", "2026-03-17",
        [
            "deepseek-ai/deepseek-vl2", "Pro/Qwen/Qwen2-7B-Instruct", "Pro/Qwen/Qwen2.5-Coder-7B-Instruct",
            "Pro/Qwen/Qwen2.5-VL-7B-Instruct", "Pro/THUDM/glm-4-9b-chat", "Qwen/Qwen2-7B-Instruct",
            "Qwen/Qwen2.5-Coder-7B-Instruct", "Qwen/Qwen3-Next-80B-A3B-Instruct",
            "Qwen/Qwen3-Next-80B-A3B-Thinking", "THUDM/glm-4-9b-chat"
        ]);
        add("siliconflow", "2026-04-22",
        [
            "deepseek-ai/DeepSeek-V2.5", "Qwen/Qwen3-235B-A22B-Thinking-2507",
            "Qwen/Qwen3-Coder-480B-A35B-Instruct", "Qwen/Qwen3-VL-235B-A22B-Instruct",
            "Qwen/Qwen3-VL-235B-A22B-Thinking"
        ]);
        add("siliconflow", "2026-04-29",
        [
            "deepseek-ai/DeepSeek-R1-Distill-Qwen-14B", "deepseek-ai/DeepSeek-R1-Distill-Qwen-32B",
            "deepseek-ai/DeepSeek-R1-Distill-Qwen-7B", "Qwen/Qwen2-VL-72B-Instruct",
            "Qwen/Qwen2.5-Coder-32B-Instruct", "Qwen/Qwen2.5-VL-32B-Instruct", "Qwen/Qwen2.5-VL-72B-Instruct",
            "Qwen/QwQ-32B"
        ]);
        add("siliconflow", "2026-05-15",
        [
            "moonshotai/Kimi-K2-Instruct-0905", "moonshotai/Kimi-K2-Thinking",
            "Pro/moonshotai/Kimi-K2-Instruct-0905", "Pro/moonshotai/Kimi-K2-Thinking",
            "Qwen/Qwen3-235B-A22B-Instruct-2507", "Qwen/Qwen3-30B-A3B-Thinking-2507", "THUDM/GLM-4.1V-9B-Thinking",
            "THUDM/GLM-Z1-32B-0414", "zai-org/GLM-4.6", "zai-org/GLM-4.6V"
        ]);
        add("siliconflow", "2026-06-11", ["Pro/zai-org/GLM-4.7"]);
        add("siliconflow", "2026-09-11",
        [
            "MiniMaxAI/MiniMax-M2.5", "Pro/MiniMaxAI/MiniMax-M2.5", "Qwen/Qwen3.5-397B-A17B"
        ]);
        add("siliconflow", "2026-11-10", ["Pro/zai-org/GLM-5.1"]);
        add("siliconflow", "2026-11-16",
        [
            "Qwen/Qwen3-Coder-30B-A3B-Instruct", "Qwen/Qwen3-VL-30B-A3B-Thinking", "Qwen/Qwen3.5-122B-A10B",
            "tencent/Hunyuan-A13B-Instruct", "zai-org/GLM-4.5V"
        ]);
        add("siliconflow", "2026-12-07", ["tencent/Hy4-preview"]);

        // https://platform.minimax.cn/docs/faq/models
        // Officially retired as of this verification date. MiniMax does not publish the original date.
        // M2.5 and M2.7 are still valid aliases for M Plan and Token Plan users.
        add("minimax", "2026-12-16", ["M2-her", "MiniMax-M2", "MiniMax-M2.1", "MiniMax-M2.1-highspeed"]);
    }
}

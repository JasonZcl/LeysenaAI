namespace LeysenaAI;

internal sealed record TokenRate(decimal Input, decimal Cached, decimal Output)
{
    public bool Valid => Input is >= 0 and <= 1_000_000 && Cached is >= 0 and <= 1_000_000 && Output is >= 0 and <= 1_000_000;
    public decimal? Estimate(long input, long cached, long output, decimal writePremium = 0) =>
        !Valid || cached > input || input < 0 || output < 0 || cached < 0 ? null :
            ((input - cached + writePremium) * Input + cached * Cached + output * Output) / 1_000_000m;
}

internal sealed record ModelPrice(ToolBinding Target, TokenRate Rates, bool Yuan = false)
{
    public TokenRate InDollars(decimal rate) => !Yuan ? Rates :
        new(Rates.Input / rate, Rates.Cached / rate, Rates.Output / rate);
}

internal static class ProviderPricing
{
    // Public standard token rates captured 2026-12-15. External tools and special plans are excluded.
    public static TokenRate? RateFor(ModelSettings service, long input, DateTimeOffset at)
    {
        var model = service.Model.ToLowerInvariant();
        var url = service.BaseUrl.TrimEnd('/');
        if (service.Provider == ModelProvider.Claude && url == "https://api.anthropic.com/v1")
            return model switch
            {
                "claude-sonnet-4-6" or "claude-sonnet-4-5" => new(3, .3m, 15),
                "claude-haiku-4-5" => new(1, .1m, 5),
                "claude-opus-4-5" or "claude-opus-4-6" or "claude-opus-4-7" or "claude-opus-4-8" or
                    "claude-opus-5" => new(5, .5m, 25),
                "claude-sonnet-5" => new(2, .2m, 10),
                "claude-fable-5" => new(10, 1, 50),
                _ => null
            };
        if (service.Provider == ModelProvider.Gemini && url is "https://generativelanguage.googleapis.com/v1beta" or
            "https://generativelanguage.googleapis.com/v1")
            return model switch
            {
                "gemini-4-carbon" => new(4, .2m, 20),
                "gemini-3.5-flash-lite" => new(.30m, .03m, 2.50m),
                "gemini-3.1-pro-preview" => input > 200_000 ? new(4, .4m, 18) : new(2, .2m, 12),
                "gemini-3-flash-preview" => new(.50m, .05m, 3),
                _ => null
            };
        if (service.Provider == ModelProvider.Compatible && url is "https://api.deepseek.com" or "https://api.deepseek.com/v1")
        {
            var utc = at.UtcDateTime;
            var peak = utc.DayOfWeek is not (DayOfWeek.Saturday or DayOfWeek.Sunday) && utc.Hour is >= 1 and < 4 or >= 6 and < 10;
            return model switch
            {
                "deepseek-flash" or "deepseek-v4-flash" => peak ? new(.30m, .006m, 1.20m) : new(.15m, .003m, .60m),
                "deepseek-v4-pro" => peak ? new(1.32m, .044m, 3.96m) : new(.66m, .022m, 1.98m),
                _ => null
            };
        }
        return null;
    }
}

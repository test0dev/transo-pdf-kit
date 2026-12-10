"""Run BabelDOC 0.8.1 with empty-response handling for the Transo provider."""
from babeldoc import main
from babeldoc.translator.translator import OpenAITranslator


class TransoTranslator(OpenAITranslator):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        # Older BabelDOC runs cached empty strings as successful translations.
        # Retain valid translations, including those from before this fix.
        get_cached = self.cache.get

        def get_nonempty(prompt):
            cached = get_cached(prompt)
            return cached if cached and cached.strip() else None

        self.cache.get = get_nonempty
        if self.model == "deepseek-flash":
            self.extra_body["thinking"] = {"type": "disabled"}

    def do_llm_translate(self, text, rate_limit_params=None):
        if text is None:  # BabelDOC probes LLM support before translating.
            return None
        for _ in range(2):
            result = super().do_llm_translate(text, rate_limit_params)
            if result:
                return result
        # BaseTranslator writes to its cache only after this method returns.
        raise ValueError("Translation provider returned empty content twice")


if __name__ == "__main__":
    main.OpenAITranslator = TransoTranslator
    main.cli()

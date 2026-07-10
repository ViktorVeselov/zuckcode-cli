import path from "path"

process.env.ZUCKCLI_DB = ":memory:"
process.env.ZUCKCLI_MODELS_PATH = path.join(import.meta.dir, "plugin", "fixtures", "models-dev.json")
process.env.ZUCKCLI_DISABLE_MODELS_FETCH = "true"

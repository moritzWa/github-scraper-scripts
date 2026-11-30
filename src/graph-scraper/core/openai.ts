import dotenv from "dotenv";
import OpenAI from "openai";
import { recordLlm, recordWebSearchTool } from "../../utils/usage.js";

dotenv.config();

if (!process.env.OPENAI_API_KEY) {
  console.error(
    "OpenAIError: The OPENAI_API_KEY environment variable is missing or empty; " +
      "either provide it, or instantiate the OpenAI client with an apiKey option, " +
      "like new OpenAI({ apiKey: 'My API Key' })."
  );
  // Potentially throw an error here or exit, depending on desired behavior
  // For now, we'll log and proceed, which might lead to runtime errors if the key is truly needed immediately.
}

const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY, // This will be undefined if not set, OpenAI constructor handles it
});

// Record token usage of every call for cost reporting.
const track = (obj: any, method: string, webSearch = false) => {
  const orig = obj[method].bind(obj);
  obj[method] = async (...args: any[]) => {
    const res = await orig(...args);
    const u = res?.usage;
    recordLlm(res?.model ?? args[0]?.model ?? "gpt-4o", u?.prompt_tokens ?? u?.input_tokens ?? 0, u?.completion_tokens ?? u?.output_tokens ?? 0);
    if (webSearch) recordWebSearchTool();
    return res;
  };
};
track(openai.chat.completions, "create");
track(openai.beta.chat.completions, "parse");
track(openai.responses, "create", true);

export default openai;

import test from "node:test";
import assert from "node:assert/strict";
import { runWithAbortTimeout, parseResponsesSseStream } from "../src/background/llm-client.js";

test("runWithAbortTimeout aborts stalled SSE stream body read after timeout (ISS-5a)", async () => {
  // 模拟服务端先返回响应头，再永远不关闭 SSE 流
  const hangingStream = new ReadableStream({
    start(controller) {
      controller.enqueue(
        new TextEncoder().encode(
          'data: {"type":"response.output_text.delta","delta":"一半"}\n\n'
        )
      );
      // 故意不 close，模拟网络挂起
    }
  });
  const fakeResponse = new Response(hangingStream, { status: 200 });

  await assert.rejects(
    () =>
      runWithAbortTimeout(120, async (signal) => {
        return parseResponsesSseStream(fakeResponse, signal);
      }),
    /模型请求超时/
  );
});

test("parseResponsesSseStream cleanly extracts completed text from SSE deltas", async () => {
  const sseBody = [
    'data: {"type":"response.output_text.delta","delta":"{\\"speak\\":true,"}\n\n',
    'data: {"type":"response.output_text.delta","delta":"\\"emotion\\":\\"happy\\",\\"text\\":\\"帅炸了\\"}"}\n\n',
    "data: [DONE]\n\n"
  ].join("");
  const res = new Response(sseBody, { status: 200 });
  const text = await parseResponsesSseStream(res);
  assert.equal(text, '{"speak":true,"emotion":"happy","text":"帅炸了"}');
});

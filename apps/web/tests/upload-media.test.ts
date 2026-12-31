import assert from "node:assert/strict";
import { test } from "node:test";
import { uploadMedia } from "../app/components/upload-media.ts";

test("uploads directly using a signed URL and uses the local proxy when requested", async () => {
  const originalFetch = globalThis.fetch;
  const originalXhr = globalThis.XMLHttpRequest;
  const requests: { method: string; url: string; headers: Record<string, string>; body: unknown }[] = [];
  let authorization: Record<string, unknown> = {
    signedUrl: "https://example.supabase.co/signed", publicKey: "public-key", media: { file: "photo.png" },
  };
  class FakeXhr {
    upload: { onprogress?: (event: { lengthComputable: boolean; loaded: number; total: number }) => void } = {};
    onload?: () => void;
    onerror?: () => void;
    onabort?: () => void;
    status = 200;
    responseText = '{"media":{"file":"local.png"}}';
    request = { method: "", url: "", headers: {} as Record<string, string>, body: null as unknown };
    open(method: string, url: string) { this.request.method = method; this.request.url = url; }
    setRequestHeader(name: string, value: string) { this.request.headers[name] = value; }
    send(body: unknown) {
      this.request.body = body;
      requests.push(this.request);
      this.upload.onprogress?.({ lengthComputable: true, loaded: 1, total: 1 });
      this.onload?.();
    }
  }
  globalThis.fetch = async () => Response.json(authorization);
  globalThis.XMLHttpRequest = FakeXhr as unknown as typeof XMLHttpRequest;
  try {
    const file = new File(["content"], "test.png", { type: "image/png" });
    const progress: number[] = [];
    assert.deepEqual(await uploadMedia("/api/profile/media", file, (value) => progress.push(value)), { file: "photo.png" });
    assert.equal(requests[0].method, "PUT");
    assert.equal(requests[0].url, "https://example.supabase.co/signed");
    assert.equal(requests[0].headers.apikey, "public-key");
    assert.equal(requests[0].headers["x-upsert"], "false");
    assert.equal(requests[0].body, file);
    assert.deepEqual(progress, [100]);
    authorization = { proxy: true };
    assert.deepEqual(await uploadMedia("/api/profile/media", file, () => {}), { file: "local.png" });
    assert.equal(requests[1].method, "POST");
    assert.ok(requests[1].body instanceof FormData);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.XMLHttpRequest = originalXhr;
  }
});

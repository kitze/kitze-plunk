import { describe, expect, it } from "vitest";

import {
  createPlunkClient,
  isPlunkApiError,
  parsePlunkSender,
  PLUNK_DEFAULT_API_URL,
  PlunkApiError,
  textToHtml,
} from "./index";

interface RecordedRequest {
  body: string;
  headers: Headers;
  method: string;
  signal: AbortSignal | null | undefined;
  url: string;
}

const jsonResponse = (status: number, body: unknown) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), {
    headers: { "content-type": "application/json" },
    status,
  });

const clientWithResponse = (
  response: Response | ((req: RecordedRequest) => Response),
  options: {
    apiUrl?: string;
    defaultFrom?: string | { email: string; name?: string };
    headers?: Record<string, string>;
  } = {}
) => {
  const requests: RecordedRequest[] = [];
  const client = createPlunkClient({
    apiUrl: options.apiUrl ?? "https://plunk.test/",
    defaultFrom: options.defaultFrom,
    fetch: (input, init) => {
      const recorded: RecordedRequest = {
        body: String(init?.body ?? ""),
        headers: new Headers(init?.headers),
        method: init?.method ?? "GET",
        signal: init?.signal,
        url: String(input),
      };
      requests.push(recorded);
      const res = typeof response === "function" ? response(recorded) : response;
      return Promise.resolve(res);
    },
    headers: options.headers,
    secretKey: "sk_test",
  });
  return { client, requests };
};

const baseSendRequest = {
  body: "<p>hi</p>",
  from: { email: "hello@zts.test", name: "ZTS" },
  idempotencyKey: "idem-1",
  subject: "Hello",
  to: "user@example.com",
};

describe("plunk client", () => {
  it("validates secretKey and apiUrl configuration", () => {
    expect(() => createPlunkClient({ secretKey: "   " })).toThrow(PlunkApiError);
    expect(() =>
      createPlunkClient({ apiUrl: "   ", secretKey: "sk_test" })
    ).toThrow(PlunkApiError);
  });

  it("defaults to PLUNK_DEFAULT_API_URL", async () => {
    const requests: RecordedRequest[] = [];
    const client = createPlunkClient({
      fetch: (input, init) => {
        requests.push({
          body: String(init?.body ?? ""),
          headers: new Headers(init?.headers),
          method: init?.method ?? "GET",
          signal: init?.signal,
          url: String(input),
        });
        return Promise.resolve(
          jsonResponse(200, {
            data: { emails: [], timestamp: "2026-09-04T00:00:00.000Z" },
            success: true,
          })
        );
      },
      secretKey: "sk_test",
    });

    await client.sendEmail(baseSendRequest);
    expect(requests[0]?.url).toBe(`${PLUNK_DEFAULT_API_URL}/v1/send`);
  });

  it("posts to /v1/send with bearer auth and idempotency key (send & sendEmail)", async () => {
    const { client, requests } = clientWithResponse(() =>
      jsonResponse(200, {
        data: {
          emails: [
            {
              contact: { email: "user@example.com", id: "cnt_1" },
              email: "eml_1",
            },
          ],
          timestamp: "2026-09-04T00:00:00.000Z",
        },
        success: true,
      })
    );

    const result = await client.send(baseSendRequest);
    expect(result.emails[0]?.email).toBe("eml_1");

    const result2 = await client.sendEmail({
      ...baseSendRequest,
      idempotencyKey: "idem-2",
    });
    expect(result2.emails[0]?.contact.id).toBe("cnt_1");

    expect(requests).toHaveLength(2);
    const [sent] = requests;
    expect(sent?.method).toBe("POST");
    expect(sent?.url).toBe("https://plunk.test/v1/send");
    expect(sent?.headers.get("authorization")).toBe("Bearer sk_test");
    expect(sent?.headers.get("idempotency-key")).toBe("idem-1");
    expect(JSON.parse(sent?.body ?? "{}")).toEqual({
      body: "<p>hi</p>",
      from: { email: "hello@zts.test", name: "ZTS" },
      subject: "Hello",
      to: "user@example.com",
    });
  });

  it("normalizes RFC 5322 display-name senders and supports defaultFrom", async () => {
    const { client, requests } = clientWithResponse(
      () =>
        jsonResponse(200, {
          data: { emails: [], timestamp: "2026-09-04T00:00:00.000Z" },
          success: true,
        }),
      { defaultFrom: '"Kitze Apps" <hello@kitze.io>' }
    );

    await client.sendEmail({
      body: "<p>Welcome</p>",
      subject: "Welcome",
      to: ["a@example.com", "b@example.com"],
    });

    expect(JSON.parse(requests[0]?.body ?? "{}")).toEqual({
      body: "<p>Welcome</p>",
      from: { email: "hello@kitze.io", name: "Kitze Apps" },
      subject: "Welcome",
      to: ["a@example.com", "b@example.com"],
    });
  });

  it("rejects empty recipients or body before making network calls", async () => {
    const { client, requests } = clientWithResponse(jsonResponse(200, {}));

    await expect(
      client.sendEmail({ body: "<p>hi</p>", subject: "Hi", to: [] })
    ).rejects.toThrow(PlunkApiError);

    await expect(
      client.sendEmail({ body: "   ", subject: "Hi", to: "u@example.com" })
    ).rejects.toThrow(PlunkApiError);

    expect(requests).toHaveLength(0);
  });

  it("surfaces Plunk's structured error envelope", async () => {
    const { client } = clientWithResponse(
      jsonResponse(422, {
        error: {
          code: "VALIDATION_ERROR",
          errors: [{ field: "from", message: "Domain not verified" }],
          message: "Request validation failed",
          requestId: "req_1",
          statusCode: 422,
          suggestion: "Verify the sending domain.",
        },
        success: false,
      })
    );

    const failure = await client.sendEmail(baseSendRequest).catch((error) => error);

    expect(isPlunkApiError(failure)).toBe(true);
    const apiError = isPlunkApiError(failure) ? failure : null;
    expect(apiError?.code).toBe("VALIDATION_ERROR");
    expect(apiError?.statusCode).toBe(422);
    expect(apiError?.requestId).toBe("req_1");
    expect(apiError?.suggestion).toBe("Verify the sending domain.");
    expect(apiError?.fieldErrors).toEqual([
      { field: "from", message: "Domain not verified" },
    ]);
    expect(apiError?.message).toBe(
      "[VALIDATION_ERROR] Request validation failed"
    );
  });

  it("reports non-JSON responses (e.g. gateway errors) without throwing a parse error", async () => {
    const { client } = clientWithResponse(
      new Response("<html>502 Bad Gateway</html>", { status: 502 })
    );

    const failure = await client.sendEmail(baseSendRequest).catch((error) => error);

    expect(failure).toBeInstanceOf(PlunkApiError);
    const apiError = isPlunkApiError(failure) ? failure : null;
    expect(apiError?.code).toBe("UNEXPECTED_RESPONSE");
    expect(apiError?.statusCode).toBe(502);
    expect(apiError?.message).toContain("502 Bad Gateway");
  });

  it("tracks events via POST /v1/track (enveloped and flat responses)", async () => {
    const { client, requests } = clientWithResponse(
      jsonResponse(200, {
        data: {
          contact: "cnt_1",
          event: "evt_1",
          timestamp: "2026-09-04T00:00:00.000Z",
        },
        success: true,
      })
    );

    const result = await client.trackEvent({
      data: { plan: "pro" },
      email: "user@example.com",
      event: "upgraded",
      subscribed: true,
    });

    expect(result).toEqual({
      contact: "cnt_1",
      event: "evt_1",
      timestamp: "2026-09-04T00:00:00.000Z",
    });
    expect(requests[0]?.url).toBe("https://plunk.test/v1/track");
    expect(JSON.parse(requests[0]?.body ?? "{}")).toEqual({
      data: { plan: "pro" },
      email: "user@example.com",
      event: "upgraded",
      subscribed: true,
    });

    const flat = clientWithResponse(
      jsonResponse(200, {
        contact: "cnt_2",
        event: "evt_2",
        success: true,
        timestamp: "2026-09-04T01:00:00.000Z",
      })
    );
    const flatResult = await flat.client.trackEvent({
      email: "flat@example.com",
      event: "signed-up",
    });
    expect(flatResult.contact).toBe("cnt_2");
  });

  it("upserts contacts via POST /v1/contacts", async () => {
    const { client, requests } = clientWithResponse(
      jsonResponse(200, {
        data: {
          data: { role: "founder" },
          email: "kitze@example.com",
          id: "cnt_42",
          subscribed: true,
        },
        success: true,
      })
    );

    const contact = await client.upsertContact({
      data: { role: "founder" },
      email: "kitze@example.com",
      subscribed: true,
    });

    expect(contact).toEqual({
      data: { role: "founder" },
      email: "kitze@example.com",
      id: "cnt_42",
      subscribed: true,
    });
    expect(requests[0]?.url).toBe("https://plunk.test/v1/contacts");
    expect(requests[0]?.method).toBe("POST");
  });

  it("deletes contacts via DELETE /v1/contacts by id or email", async () => {
    const { client, requests } = clientWithResponse((req) => {
      const body = JSON.parse(req.body) as { id?: string; email?: string };
      if (body.id) {
        return jsonResponse(200, {
          data: { id: body.id, success: true },
          success: true,
        });
      }
      return new Response(null, { status: 204 });
    });

    const byId = await client.deleteContact("cnt_99");
    expect(byId).toEqual({ id: "cnt_99", success: true });
    expect(requests[0]?.method).toBe("DELETE");
    expect(requests[0]?.url).toBe("https://plunk.test/v1/contacts");
    expect(JSON.parse(requests[0]?.body ?? "{}")).toEqual({ id: "cnt_99" });

    const byEmail = await client.deleteContact({ email: "gone@example.com" });
    expect(byEmail).toEqual({ email: "gone@example.com", success: true });
    expect(JSON.parse(requests[1]?.body ?? "{}")).toEqual({
      email: "gone@example.com",
    });
  });

  it("subscribes and unsubscribes contacts", async () => {
    const { client, requests } = clientWithResponse(() =>
      jsonResponse(200, { success: true })
    );

    await client.subscribe("a@example.com");
    await client.unsubscribe("a@example.com");

    expect(requests[0]?.url).toBe("https://plunk.test/v1/contacts/subscribe");
    expect(requests[1]?.url).toBe("https://plunk.test/v1/contacts/unsubscribe");
    expect(JSON.parse(requests[0]?.body ?? "{}")).toEqual({
      email: "a@example.com",
    });
  });

  it("forwards custom headers and AbortSignal", async () => {
    const controller = new AbortController();
    const { client, requests } = clientWithResponse(
      jsonResponse(200, {
        data: { emails: [], timestamp: "2026-09-04T00:00:00.000Z" },
        success: true,
      }),
      { headers: { "X-App-Name": "flavors" } }
    );

    await client.sendEmail({ ...baseSendRequest, signal: controller.signal });
    expect(requests[0]?.headers.get("x-app-name")).toBe("flavors");
    expect(requests[0]?.signal).toBe(controller.signal);
  });
});

describe("helpers", () => {
  it("parses bare emails and RFC 5322 display-name senders", () => {
    expect(parsePlunkSender("hello@example.com")).toBe("hello@example.com");
    expect(parsePlunkSender("Flavors <hello@flavors.design>")).toEqual({
      email: "hello@flavors.design",
      name: "Flavors",
    });
    expect(parsePlunkSender('"Zero To Shipped" <hi@zts.dev>')).toEqual({
      email: "hi@zts.dev",
      name: "Zero To Shipped",
    });
    expect(parsePlunkSender("<bare@example.com>")).toBe("bare@example.com");
  });

  it("escapes plain text into safe HTML pre blocks", () => {
    expect(textToHtml(`Hi <kitze> & "friends" 'yo'`)).toBe(
      '<pre style="font-family:inherit;white-space:pre-wrap">Hi &lt;kitze&gt; &amp; &quot;friends&quot; &#39;yo&#39;</pre>'
    );
  });
});

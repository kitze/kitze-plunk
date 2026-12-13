import { z } from "zod";

/**
 * Default Plunk Next public API base URL.
 * https://docs.useplunk.com/api-reference/public-api/sendEmail
 */
export const PLUNK_DEFAULT_API_URL = "https://next-api.useplunk.com";

export const plunkFieldErrorSchema = z.object({
  code: z.string().optional(),
  field: z.string().optional(),
  message: z.string(),
});

export const plunkErrorEnvelopeSchema = z.object({
  error: z.object({
    code: z.string(),
    errors: z.array(plunkFieldErrorSchema).optional(),
    message: z.string(),
    requestId: z.string().optional(),
    statusCode: z.number().optional(),
    suggestion: z.string().optional(),
  }),
  success: z.literal(false),
});

export const plunkSentContactSchema = z.object({
  email: z.string(),
  id: z.string(),
});

export const plunkSentEmailSchema = z.object({
  contact: plunkSentContactSchema,
  email: z.string(),
});

export const plunkSendDataSchema = z.object({
  emails: z.array(plunkSentEmailSchema),
  timestamp: z.string(),
});

export const plunkSendSuccessSchema = z.object({
  data: plunkSendDataSchema,
  success: z.literal(true),
});

export const plunkSendResponseSchema = z.union([
  plunkSendSuccessSchema,
  plunkErrorEnvelopeSchema,
]);

export const plunkTrackDataSchema = z
  .object({
    contact: z.string().optional(),
    event: z.string().optional(),
    timestamp: z.string().optional(),
  })
  .refine(
    (value) =>
      value.contact !== undefined ||
      value.event !== undefined ||
      value.timestamp !== undefined,
    "Missing tracking result"
  );

export const plunkContactSchema = z.object({
  data: z.record(z.string(), z.unknown()).optional(),
  email: z.string(),
  id: z.string(),
  subscribed: z.boolean().optional(),
});

export const plunkDeleteContactDataSchema = z
  .object({
    email: z.string().optional(),
    id: z.string().optional(),
    success: z.literal(true).optional(),
  })
  .refine(
    (value) =>
      value.id !== undefined ||
      value.email !== undefined ||
      value.success === true,
    "Missing deletion acknowledgement"
  );

const plunkSuccessAcknowledgementSchema = z.object({
  success: z.literal(true),
});

export type PlunkFieldError = z.infer<typeof plunkFieldErrorSchema>;
export type PlunkSentContact = z.infer<typeof plunkSentContactSchema>;
export type PlunkSentEmail = z.infer<typeof plunkSentEmailSchema>;
export type PlunkSendResult = z.infer<typeof plunkSendDataSchema>;
export type PlunkTrackEventResult = z.infer<typeof plunkTrackDataSchema>;
export type PlunkContact = z.infer<typeof plunkContactSchema>;
export type PlunkDeleteContactResult = z.infer<typeof plunkDeleteContactDataSchema>;

export interface PlunkSender {
  email: string;
  name?: string;
}

export interface PlunkRequestOptions {
  /** Optional AbortSignal to cancel the underlying fetch call. */
  signal?: AbortSignal;
}

export interface PlunkSendRequest extends PlunkRequestOptions {
  /** HTML body (use `textToHtml` to safely wrap plain text). */
  body: string;
  /**
   * Sender address. Accepts a bare email, an RFC 5322 string like
   * `"My App <hello@example.com>"` (automatically normalized for Plunk Next),
   * or a `{ email, name }` object. Falls back to `defaultFrom` on the client.
   */
  from?: string | PlunkSender;
  /** Custom SMTP / email headers. */
  headers?: Record<string, string>;
  /** Plunk refuses a repeated key with 409 instead of sending twice. */
  idempotencyKey?: string;
  /** Optional Reply-To address. */
  reply?: string;
  /** Email subject line. */
  subject: string;
  /** Optional contact subscription flag. */
  subscribed?: boolean;
  /** Single recipient or array of recipients. */
  to: string | string[];
}

export interface PlunkTrackEventRequest extends PlunkRequestOptions {
  /** Arbitrary event properties attached to the contact/event. */
  data?: Record<string, unknown>;
  /** Contact email address. */
  email: string;
  /** Event identifier (e.g. `"user-signed-up"`). */
  event: string;
  /** Whether to subscribe the contact when creating/updating it. */
  subscribed?: boolean;
}

export interface PlunkUpsertContactRequest extends PlunkRequestOptions {
  /** Arbitrary contact metadata fields. */
  data?: Record<string, unknown>;
  /** Contact email address. */
  email: string;
  /** Subscription status (defaults to `true`). */
  subscribed?: boolean;
}

export type PlunkDeleteContactInput =
  | string
  | ({ id: string } & PlunkRequestOptions)
  | ({ email: string } & PlunkRequestOptions);

export interface PlunkApiErrorDetails {
  code: string;
  fieldErrors?: PlunkFieldError[];
  message: string;
  requestId?: string | undefined;
  statusCode: number;
  suggestion?: string | undefined;
}

export class PlunkApiError extends Error {
  readonly code: string;
  readonly fieldErrors: PlunkFieldError[];
  readonly requestId: string | undefined;
  readonly statusCode: number;
  readonly suggestion: string | undefined;

  constructor(details: PlunkApiErrorDetails) {
    super(`[${details.code}] ${details.message}`);
    this.name = "PlunkApiError";
    this.code = details.code;
    this.fieldErrors = details.fieldErrors ?? [];
    this.requestId = details.requestId;
    this.statusCode = details.statusCode;
    this.suggestion = details.suggestion;
  }
}

export const isPlunkApiError = (error: unknown): error is PlunkApiError =>
  error instanceof PlunkApiError;

export interface PlunkClientOptions {
  /** Base API URL (defaults to `https://next-api.useplunk.com`, supports self-hosted Plunk). */
  apiUrl?: string;
  /** Optional default `from` sender used when `sendEmail` omits `from`. */
  defaultFrom?: string | PlunkSender;
  /** Injectable `fetch` implementation (defaults to `globalThis.fetch`). */
  fetch?: typeof fetch;
  /** Extra HTTP headers included on every request. */
  headers?: Record<string, string>;
  /** Plunk secret API key (`sk_...`). */
  secretKey: string;
  /** Optional per-request timeout in milliseconds. */
  timeoutMs?: number;
}

/**
 * Parses either a bare email (`"hello@example.com"`) or an RFC 5322 display-name
 * address (`"Flavors <hello@flavors.design>"` / `"\"Flavors\" <hello@flavors.design>"`)
 * into the sender format required by Plunk Next (`POST /v1/send`).
 *
 * Plunk Next rejects display-name strings with HTTP 422 (`Invalid email`), requiring
 * either a bare email string or `{ email, name }`.
 */
export const parsePlunkSender = (raw: string): string | PlunkSender => {
  const trimmed = raw.trim();
  const lt = trimmed.lastIndexOf("<");
  const gt = trimmed.lastIndexOf(">");

  if (lt >= 0 && gt === trimmed.length - 1 && lt < gt) {
    const email = trimmed.slice(lt + 1, gt).trim();
    if (email.length > 0 && !email.includes("<") && !email.includes(">")) {
      const display = trimmed.slice(0, lt).trim();
      const name =
        display.length >= 2 && display.startsWith('"') && display.endsWith('"')
          ? display
              .slice(1, -1)
              .replace(/\\(["\\])/gu, "$1")
              .trim()
          : display;
      return name.length > 0 ? { email, name } : email;
    }
  }

  return trimmed;
};

/**
 * Safely wraps plain text in an HTML-escaped `<pre>` block for Plunk Next,
 * which requires an HTML body. Mirrors `laravel-rust-plunk::text_to_html`.
 */
export const textToHtml = (text: string): string => {
  const escaped = text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

  const prefix = /^[\r\n]/u.test(escaped) ? "\n" : "";
  return `<pre style="font-family:inherit;white-space:pre-wrap">${prefix}${escaped}</pre>`;
};

const normalizeSender = (
  sender: string | PlunkSender | undefined
): string | PlunkSender | undefined => {
  if (sender === undefined) {
    return undefined;
  }
  if (typeof sender === "string") {
    return parsePlunkSender(sender);
  }
  const email = sender.email.trim();
  const name = sender.name?.trim();
  return name ? { email, name } : { email };
};

const truncateBody = (text: string, limit = 200): string => {
  const trimmed = text.trim();
  return trimmed.length <= limit ? trimmed : `${trimmed.slice(0, limit)}…`;
};

const readResponseBody = async (response: Response) => {
  const text = await response.text();
  if (text.trim().length === 0) {
    return { json: null as unknown, text };
  }
  try {
    return { json: JSON.parse(text) as unknown, text };
  } catch {
    return { json: null as unknown, text };
  }
};

const toPlunkErrorFromEnvelope = (
  envelope: z.infer<typeof plunkErrorEnvelopeSchema>,
  httpStatus: number
): PlunkApiError => {
  const { error } = envelope;
  return new PlunkApiError({
    code: error.code,
    fieldErrors: error.errors ?? [],
    message: error.message,
    requestId: error.requestId,
    statusCode:
      httpStatus >= 200 && httpStatus < 300
        ? (error.statusCode ?? httpStatus)
        : httpStatus,
    suggestion: error.suggestion,
  });
};

const MAX_TIMEOUT_MS = 2_147_483_647;

const buildSignal = (
  requestSignal: AbortSignal | undefined,
  timeoutMs: number | undefined
): { cleanup: () => void; signal: AbortSignal | undefined } => {
  const noop = () => {};
  if (!timeoutMs || timeoutMs <= 0) {
    return { cleanup: noop, signal: requestSignal };
  }

  const hasNativeTimeout =
    typeof AbortSignal !== "undefined" &&
    typeof AbortSignal.timeout === "function";

  if (!requestSignal && hasNativeTimeout) {
    return { cleanup: noop, signal: AbortSignal.timeout(timeoutMs) };
  }

  if (
    requestSignal &&
    hasNativeTimeout &&
    typeof AbortSignal.any === "function"
  ) {
    return {
      cleanup: noop,
      signal: AbortSignal.any([requestSignal, AbortSignal.timeout(timeoutMs)]),
    };
  }

  const controller = new AbortController();
  const onAbort = () => controller.abort(requestSignal?.reason);

  if (requestSignal?.aborted) {
    onAbort();
    return { cleanup: noop, signal: controller.signal };
  }

  requestSignal?.addEventListener("abort", onAbort, { once: true });

  const timer = setTimeout(() => {
    controller.abort(new DOMException("Request timed out", "TimeoutError"));
  }, timeoutMs);

  return {
    cleanup: () => {
      clearTimeout(timer);
      requestSignal?.removeEventListener("abort", onAbort);
    },
    signal: controller.signal,
  };
};

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const unexpectedResponseError = (response: Response, text: string) =>
  new PlunkApiError({
    code: "UNEXPECTED_RESPONSE",
    message: `Plunk returned HTTP ${response.status} with an unrecognised body: ${truncateBody(text)}`,
    statusCode: response.status,
  });

const parseFlexibleDataResponse = <T>(
  schema: z.ZodType<T>,
  response: Response,
  json: unknown,
  text: string
): T => {
  const errorCheck = plunkErrorEnvelopeSchema.safeParse(json);
  if (errorCheck.success) {
    throw toPlunkErrorFromEnvelope(errorCheck.data, response.status);
  }

  if (!response.ok || !isPlainRecord(json) || json.success === false) {
    throw unexpectedResponseError(response, text);
  }

  if ("data" in json && json.success === true) {
    const enveloped = schema.safeParse(json.data);
    if (enveloped.success) {
      return enveloped.data;
    }
    throw unexpectedResponseError(response, text);
  }

  const flat = schema.safeParse(json);
  if (flat.success) {
    return flat.data;
  }

  throw unexpectedResponseError(response, text);
};

const parseContactResponse = (
  response: Response,
  json: unknown,
  text: string
): PlunkContact => {
  const errorCheck = plunkErrorEnvelopeSchema.safeParse(json);
  if (errorCheck.success) {
    throw toPlunkErrorFromEnvelope(errorCheck.data, response.status);
  }

  if (!response.ok || !isPlainRecord(json) || json.success === false) {
    throw unexpectedResponseError(response, text);
  }

  const flat = plunkContactSchema.safeParse(json);
  if (flat.success) {
    return flat.data;
  }

  const envelopedSchema = z.object({
    data: plunkContactSchema,
    success: z.literal(true),
  });
  const enveloped = envelopedSchema.safeParse(json);
  if (enveloped.success) {
    return enveloped.data.data;
  }

  throw unexpectedResponseError(response, text);
};

export const createPlunkClient = ({
  apiUrl = PLUNK_DEFAULT_API_URL,
  defaultFrom,
  fetch: fetchImpl = globalThis.fetch,
  headers: defaultHeaders,
  secretKey,
  timeoutMs,
}: PlunkClientOptions) => {
  const trimmedKey = secretKey.trim();
  if (!trimmedKey) {
    throw new PlunkApiError({
      code: "INVALID_CONFIG",
      message: "Plunk secretKey must not be empty.",
      statusCode: 0,
    });
  }

  const baseUrl = apiUrl.trim().replace(/\/+$/u, "");
  if (!baseUrl) {
    throw new PlunkApiError({
      code: "INVALID_CONFIG",
      message: "Plunk apiUrl must not be empty.",
      statusCode: 0,
    });
  }

  if (
    timeoutMs !== undefined &&
    (!Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 0 ||
      timeoutMs > MAX_TIMEOUT_MS)
  ) {
    throw new PlunkApiError({
      code: "INVALID_CONFIG",
      message: `timeoutMs must be an integer between 0 and ${MAX_TIMEOUT_MS}.`,
      statusCode: 0,
    });
  }

  const requestJson = async (
    method: "POST" | "DELETE",
    path: string,
    body: Record<string, unknown>,
    options?: { idempotencyKey?: string; signal?: AbortSignal }
  ): Promise<{ json: unknown; response: Response; text: string }> => {
    const trimmedIdem = options?.idempotencyKey?.trim();
    if (options?.idempotencyKey !== undefined && !trimmedIdem) {
      throw new PlunkApiError({
        code: "INVALID_REQUEST",
        message: "Idempotency key must not be empty.",
        statusCode: 400,
      });
    }

    const { cleanup, signal } = buildSignal(options?.signal, timeoutMs);

    const headers = new Headers(defaultHeaders);
    headers.set("Authorization", `Bearer ${trimmedKey}`);
    headers.set("Content-Type", "application/json");
    if (trimmedIdem) {
      headers.set("Idempotency-Key", trimmedIdem);
    }

    try {
      const response = await fetchImpl(`${baseUrl}${path}`, {
        body: JSON.stringify(body),
        headers,
        method,
        ...(signal ? { signal } : {}),
      });

      const parsed = await readResponseBody(response);
      return { ...parsed, response };
    } finally {
      cleanup();
    }
  };

  /**
   * Sends a transactional email via `POST /v1/send`.
   */
  const sendEmail = async ({
    from,
    idempotencyKey,
    signal,
    ...rest
  }: PlunkSendRequest): Promise<PlunkSendResult> => {
    const isArray = Array.isArray(rest.to);
    const recipients = Array.from(isArray ? rest.to : [rest.to], (email) =>
      typeof email === "string" ? email.trim() : ""
    );
    if (
      recipients.length === 0 ||
      recipients.some((email) => email.length === 0)
    ) {
      throw new PlunkApiError({
        code: "INVALID_REQUEST",
        message: "At least one non-empty recipient email is required.",
        statusCode: 400,
      });
    }
    if (rest.body.trim().length === 0) {
      throw new PlunkApiError({
        code: "INVALID_REQUEST",
        message: "Email body must not be empty.",
        statusCode: 400,
      });
    }

    const resolvedFrom = normalizeSender(from ?? defaultFrom);
    const payload: Record<string, unknown> = {
      ...rest,
      to: isArray ? recipients : recipients[0],
      ...(resolvedFrom !== undefined ? { from: resolvedFrom } : {}),
    };

    const { json, response, text } = await requestJson(
      "POST",
      "/v1/send",
      payload,
      { idempotencyKey, signal }
    );

    const parsed = plunkSendResponseSchema.safeParse(json);
    if (!parsed.success) {
      throw new PlunkApiError({
        code: "UNEXPECTED_RESPONSE",
        message: `Plunk returned HTTP ${response.status} with an unrecognised body: ${truncateBody(text)}`,
        statusCode: response.status,
      });
    }

    if (!parsed.data.success) {
      throw toPlunkErrorFromEnvelope(parsed.data, response.status);
    }

    if (!response.ok) {
      throw new PlunkApiError({
        code: "UNEXPECTED_RESPONSE",
        message: `Plunk returned HTTP ${response.status} with an unexpected success envelope.`,
        statusCode: response.status,
      });
    }

    return parsed.data.data;
  };

  /**
   * Tracks a contact event via `POST /v1/track`.
   */
  const trackEvent = async ({
    data,
    email,
    event,
    signal,
    subscribed,
  }: PlunkTrackEventRequest): Promise<PlunkTrackEventResult> => {
    if (event.trim().length === 0 || email.trim().length === 0) {
      throw new PlunkApiError({
        code: "INVALID_REQUEST",
        message: "Both event name and email are required.",
        statusCode: 400,
      });
    }

    const payload: Record<string, unknown> = {
      email: email.trim(),
      event: event.trim(),
      ...(subscribed !== undefined ? { subscribed } : {}),
      ...(data && Object.keys(data).length > 0 ? { data } : {}),
    };

    const { json, response, text } = await requestJson(
      "POST",
      "/v1/track",
      payload,
      { signal }
    );

    return parseFlexibleDataResponse(plunkTrackDataSchema, response, json, text);
  };

  /**
   * Creates or updates a contact via `POST /v1/contacts`.
   */
  const upsertContact = async ({
    data,
    email,
    signal,
    subscribed = true,
  }: PlunkUpsertContactRequest): Promise<PlunkContact> => {
    if (email.trim().length === 0) {
      throw new PlunkApiError({
        code: "INVALID_REQUEST",
        message: "Contact email must not be empty.",
        statusCode: 400,
      });
    }

    const payload: Record<string, unknown> = {
      email: email.trim(),
      subscribed,
      ...(data && Object.keys(data).length > 0 ? { data } : {}),
    };

    const { json, response, text } = await requestJson(
      "POST",
      "/v1/contacts",
      payload,
      { signal }
    );

    return parseContactResponse(response, json, text);
  };

  /**
   * Deletes a contact via `DELETE /v1/contacts`.
   * Accepts a contact ID string, `{ id }`, or `{ email }`.
   */
  const deleteContact = async (
    input: PlunkDeleteContactInput
  ): Promise<PlunkDeleteContactResult> => {
    let payload: Record<string, unknown>;
    let signal: AbortSignal | undefined;

    if (typeof input === "string") {
      const id = input.trim();
      if (!id) {
        throw new PlunkApiError({
          code: "INVALID_REQUEST",
          message: "Contact id must not be empty.",
          statusCode: 400,
        });
      }
      payload = { id };
    } else if ("id" in input) {
      const id = input.id.trim();
      if (!id) {
        throw new PlunkApiError({
          code: "INVALID_REQUEST",
          message: "Contact id must not be empty.",
          statusCode: 400,
        });
      }
      payload = { id };
      signal = input.signal;
    } else {
      const email = input.email.trim();
      if (!email) {
        throw new PlunkApiError({
          code: "INVALID_REQUEST",
          message: "Contact email must not be empty.",
          statusCode: 400,
        });
      }
      payload = { email };
      signal = input.signal;
    }

    const { json, response, text } = await requestJson(
      "DELETE",
      "/v1/contacts",
      payload,
      { signal }
    );

    if (response.status === 204 || (response.ok && text.trim().length === 0)) {
      return {
        ...(typeof payload.id === "string" ? { id: payload.id } : {}),
        ...(typeof payload.email === "string" ? { email: payload.email } : {}),
        success: true,
      };
    }

    return parseFlexibleDataResponse(
      plunkDeleteContactDataSchema,
      response,
      json,
      text
    );
  };

  const updateSubscription = async (
    path: "/v1/contacts/subscribe" | "/v1/contacts/unsubscribe",
    email: string,
    options?: PlunkRequestOptions
  ): Promise<void> => {
    const trimmed = email.trim();
    if (!trimmed) {
      throw new PlunkApiError({
        code: "INVALID_REQUEST",
        message: "Email must not be empty.",
        statusCode: 400,
      });
    }

    const { json, response, text } = await requestJson(
      "POST",
      path,
      { email: trimmed },
      { signal: options?.signal }
    );

    const errorCheck = plunkErrorEnvelopeSchema.safeParse(json);
    if (errorCheck.success) {
      throw toPlunkErrorFromEnvelope(errorCheck.data, response.status);
    }

    if (response.status === 204) {
      return;
    }

    if (
      response.ok &&
      plunkSuccessAcknowledgementSchema.safeParse(json).success
    ) {
      return;
    }

    throw unexpectedResponseError(response, text);
  };

  /** Subscribes an email address via `POST /v1/contacts/subscribe`. */
  const subscribe = (
    email: string,
    options?: PlunkRequestOptions
  ): Promise<void> => updateSubscription("/v1/contacts/subscribe", email, options);

  /** Unsubscribes an email address via `POST /v1/contacts/unsubscribe`. */
  const unsubscribe = (
    email: string,
    options?: PlunkRequestOptions
  ): Promise<void> =>
    updateSubscription("/v1/contacts/unsubscribe", email, options);

  return {
    deleteContact,
    send: sendEmail,
    sendEmail,
    subscribe,
    trackEvent,
    unsubscribe,
    upsertContact,
  };
};

export type PlunkClient = ReturnType<typeof createPlunkClient>;

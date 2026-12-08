/** Network helpers shared by the research tools. */

export interface FetchOptions {
	timeoutMs?: number;
	retries?: number;
	headers?: Record<string, string>;
	signal?: AbortSignal;
	fetchImpl?: typeof fetch;
}

export class HttpError extends Error {
	constructor(
		message: string,
		readonly status: number,
	) {
		super(message);
		this.name = "HttpError";
	}
}

const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Fetches a URL with a per-attempt timeout and bounded retries. Retries cover
 * network errors, timeouts and transient HTTP statuses; other statuses are
 * returned to the caller so tools can report a precise reason.
 */
export async function fetchWithRetry(url: string, options: FetchOptions = {}): Promise<Response> {
	const { timeoutMs = 15_000, retries = 2, headers, signal, fetchImpl = fetch } = options;
	let lastError: unknown;

	for (let attempt = 0; attempt <= retries; attempt++) {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), timeoutMs);
		const abortParent = () => controller.abort(signal?.reason);
		signal?.addEventListener("abort", abortParent, { once: true });
		try {
			const response = await fetchImpl(url, {
				headers: { "user-agent": "social-agent/0.1 (+content research)", accept: "*/*", ...headers },
				signal: controller.signal,
				redirect: "follow",
			});
			if (RETRYABLE_STATUS.has(response.status) && attempt < retries) {
				lastError = new HttpError(`HTTP ${response.status} from ${url}`, response.status);
			} else {
				return response;
			}
		} catch (error) {
			lastError = error;
			if (signal?.aborted) throw error;
		} finally {
			clearTimeout(timer);
			signal?.removeEventListener("abort", abortParent);
		}
		if (attempt < retries) await sleep(300 * 2 ** attempt);
	}
	throw lastError instanceof Error ? lastError : new HttpError(`Failed to fetch ${url}`, 0);
}

export interface FetchedText {
	url: string;
	status: number;
	contentType: string;
	body: string;
}

/** Fetches text content, rejecting non-2xx responses and oversized bodies. */
export async function fetchText(
	url: string,
	options: FetchOptions & { maxBytes?: number } = {},
): Promise<FetchedText> {
	const { maxBytes = 2_000_000, ...rest } = options;
	const response = await fetchWithRetry(url, rest);
	if (!response.ok) throw new HttpError(`HTTP ${response.status} from ${url}`, response.status);
	const body = (await response.text()).slice(0, maxBytes);
	return {
		url: response.url || url,
		status: response.status,
		contentType: response.headers.get("content-type") ?? "",
		body,
	};
}

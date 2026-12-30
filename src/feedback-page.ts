/**
 * The two small pages an emailed feedback link opens: the form and the
 * confirmation. No JavaScript and no session cookie — the signed query string
 * in the link is the whole authorisation, so the pages stay pure functions of
 * their input and can be asserted in tests.
 */

import { isPlatform, PLATFORMS } from "./content";
import type { FeedbackVerdict } from "./feedback";
import { escapeHtml, platformLabel } from "./email/template";

const PAGE_STYLE =
	"margin:0;padding:24px 12px;background:#f1f5f9;font:15px/1.6 -apple-system,Segoe UI,Roboto,sans-serif;color:#0f172a";
const CARD_STYLE = "max-width:640px;margin:0 auto;padding:24px;background:#ffffff;border:1px solid #e2e8f0;border-radius:10px";
const FIELD_STYLE =
	"width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid #cbd5e1;border-radius:6px;font:14px/1.5 -apple-system,Segoe UI,Roboto,sans-serif;color:#0f172a;background:#ffffff";
const LABEL_STYLE =
	"display:block;margin:18px 0 6px 0;font:600 12px/1.4 -apple-system,Segoe UI,Roboto,sans-serif;color:#475569;text-transform:uppercase;letter-spacing:.06em";

function page(title: string, body: string): string {
	return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /><title>${escapeHtml(title)}</title></head>
<body style="${PAGE_STYLE}">
	<div style="${CARD_STYLE}">
${body}
	</div>
</body>
</html>`;
}

export interface FeedbackFormInput {
	topic: string;
	/** Platforms the idea was written for, in canonical order. */
	platforms: readonly string[];
	verdict: FeedbackVerdict;
	/** The signed search string, e.g. `run=run_1&item=0&exp=…&sig=…`. */
	query: string;
	note?: string;
	better?: string;
	errors?: readonly string[];
}

/** The form an emailed `Good` / `Not good` link opens. */
export function renderFeedbackForm(input: FeedbackFormInput): string {
	const errors = input.errors?.length
		? `<div style="margin:0 0 18px 0;padding:12px 14px;background:#fef2f2;border:1px solid #fecaca;border-radius:8px;font:14px/1.6 -apple-system,Segoe UI,Roboto,sans-serif;color:#991b1b">
				<ul style="margin:0;padding-left:18px">${input.errors.map((error) => `<li>${escapeHtml(error)}</li>`).join("")}</ul>
			</div>`
		: "";

	const platforms = [
		...PLATFORMS.filter((platform) => input.platforms.includes(platform)),
		...input.platforms.filter((platform) => !(PLATFORMS as readonly string[]).includes(platform)),
	];
	const platformOptions = [
		`<option value="">The whole idea</option>`,
		...platforms.map((platform) => {
			const label = isPlatform(platform) ? platformLabel(platform) : platform;
			return `<option value="${escapeHtml(platform)}">${escapeHtml(label)}</option>`;
		}),
	].join("");

	const radio = (verdict: FeedbackVerdict, label: string) =>
		`<label style="display:block;margin:0 0 8px 0;font:15px/1.6 -apple-system,Segoe UI,Roboto,sans-serif">
			<input type="radio" name="verdict" value="${verdict}"${input.verdict === verdict ? " checked" : ""} required /> ${label}
		</label>`;

	return page(
		"Feedback",
		`		<h1 style="margin:0 0 6px 0;font:700 20px/1.3 -apple-system,Segoe UI,Roboto,sans-serif">Was this idea good?</h1>
		<p style="margin:0 0 4px 0;color:#475569">${escapeHtml(input.topic)}</p>
		<p style="margin:0 0 12px 0;font:13px/1.6 -apple-system,Segoe UI,Roboto,sans-serif;color:#64748b">Your answer is kept and the agent follows it on future runs. Nothing is published.</p>
		${errors}
		<form method="post" action="/feedback?${escapeHtml(input.query)}">
			<div style="${LABEL_STYLE}">Verdict</div>
			${radio("bad", "Not good &mdash; do not do this again")}
			${radio("good", "Good &mdash; keep doing this")}
			<label style="${LABEL_STYLE}">Which post?
				<select name="platform" style="margin-top:6px;text-transform:none;letter-spacing:0;font-weight:400">${platformOptions}</select>
			</label>
			<div style="${LABEL_STYLE}">What was wrong?</div>
			<textarea name="note" rows="3" maxlength="600" style="${FIELD_STYLE}">${escapeHtml(input.note ?? "")}</textarea>
			<div style="${LABEL_STYLE}">What should it have said?</div>
			<textarea name="better" rows="6" maxlength="1800" style="${FIELD_STYLE}">${escapeHtml(input.better ?? "")}</textarea>
			<button type="submit" style="margin:22px 0 0 0;padding:12px 20px;border:0;border-radius:6px;background:#4f46e5;color:#ffffff;font:600 15px/1 -apple-system,Segoe UI,Roboto,sans-serif;cursor:pointer">Send feedback</button>
		</form>`,
	);
}

/** Confirmation after a feedback POST was stored. */
export function renderFeedbackThanks(input: { topic: string; verdict: FeedbackVerdict }): string {
	return page(
		"Feedback saved",
		`		<h1 style="margin:0 0 10px 0;font:700 20px/1.3 -apple-system,Segoe UI,Roboto,sans-serif">Saved</h1>
		<p style="margin:0;color:#475569">${escapeHtml(input.topic)} is marked <strong>${input.verdict === "good" ? "good" : "not good"}</strong>. The next run reads it before choosing topics, and the reviewer checks it before the package is sent.</p>
		<p style="margin:18px 0 0 0;font:13px/1.6 -apple-system,Segoe UI,Roboto,sans-serif;color:#64748b">You can close this tab.</p>`,
	);
}

/** Anything else a link can produce: expired, tampered, or an idea we no longer hold. */
export function renderFeedbackProblem(title: string, detail: string): string {
	return page(
		title,
		`		<h1 style="margin:0 0 10px 0;font:700 20px/1.3 -apple-system,Segoe UI,Roboto,sans-serif">${escapeHtml(title)}</h1>
		<p style="margin:0;color:#475569">${escapeHtml(detail)}</p>`,
	);
}

/**
 * Email rendering for the content package: one HTML body for humans and a
 * plain-text fallback. Both are pure functions of the payload so they can be
 * asserted in tests.
 */

import type { Platform } from "../content";

export interface EmailPlatformPost {
	platform: Platform;
	label: string;
	caption: string;
	hashtags: string[];
}

export interface EmailItem {
	topic: string;
	reason: string;
	sources: { title: string; url: string; publishedAt?: string }[];
	posts: EmailPlatformPost[];
	imageUrl?: string;
	altText?: string;
	/** Prompt used for generation, so a missing or wrong image can be recreated by hand. */
	imagePrompt?: string;
	/**
	 * Signed link to the feedback form for this idea. The template appends the
	 * `v=good` / `v=bad` prefill, so one link serves both verdicts.
	 */
	feedbackUrl?: string;
}

export interface EmailPayload {
	/** Human readable local time, e.g. "8 Dec 2026, 09:00 IST". */
	generatedAt: string;
	slot: string;
	items: EmailItem[];
	/** Quality-review notes, image failures, and other things the reviewer should know. */
	notes: string[];
	linkTtlDays: number;
}

const PLATFORM_LABELS: Record<Platform, string> = {
	linkedin: "LinkedIn",
	facebook: "Facebook",
	reddit: "Reddit",
	twitter : "Twitter"
};

const PLATFORM_COLORS: Record<Platform, string> = {
	linkedin: "#0a66c2",
	facebook: "#1877f2",
	reddit: "#ff4500",
	twitter: "#D9EC30"
};

export function escapeHtml(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

export function platformLabel(platform: Platform): string {
	return PLATFORM_LABELS[platform] ?? platform;
}

/** `#tag #tag2`, or an empty string when there are no hashtags. */
export function formatHashtags(hashtags: string[]): string {
	return hashtags.map((tag) => `#${tag.replace(/^#/, "")}`).join(" ");
}

/** Adds the verdict prefill to a signed feedback link, keeping existing query params. */
export function withVerdict(url: string, verdict: "good" | "bad"): string {
	return `${url}${url.includes("?") ? "&" : "?"}v=${verdict}`;
}

export function emailSubject(payload: EmailPayload): string {
	const count = payload.items.length;
	return `Content package · ${payload.generatedAt} · ${count} idea${count === 1 ? "" : "s"}`;
}

function renderItemHtml(item: EmailItem, index: number): string {
	const posts = item.posts
		.map(
			(post) => `
			<div style="margin:0 0 14px 0;padding:12px 14px;border-left:3px solid ${PLATFORM_COLORS[post.platform]};background:#f8fafc;border-radius:4px">
				<div style="font:600 12px/1.4 -apple-system,Segoe UI,Roboto,sans-serif;color:${PLATFORM_COLORS[post.platform]};text-transform:uppercase;letter-spacing:.06em;margin-bottom:6px">${escapeHtml(post.label)}</div>
				<div style="font:15px/1.6 -apple-system,Segoe UI,Roboto,sans-serif;color:#0f172a;white-space:pre-wrap">${escapeHtml(post.caption)}</div>
				${post.hashtags.length ? `<div style="font:13px/1.6 -apple-system,Segoe UI,Roboto,sans-serif;color:#475569;margin-top:8px">${escapeHtml(formatHashtags(post.hashtags))}</div>` : ""}
			</div>`,
		)
		.join("");

	const sources = item.sources
		.map((source) => {
			const date = source.publishedAt ? ` <span style="color:#64748b">· ${escapeHtml(source.publishedAt)}</span>` : "";
			return `<li style="margin:0 0 4px 0"><a href="${escapeHtml(source.url)}" style="color:#2563eb;text-decoration:none">${escapeHtml(source.title)}</a>${date}</li>`;
		})
		.join("");

	const image = item.imageUrl
		? `<div style="margin:0 0 14px 0">
				<img src="${escapeHtml(item.imageUrl)}" alt="${escapeHtml(item.altText ?? "")}" style="width:100%;max-width:600px;border-radius:8px;display:block" />
				<div style="font:12px/1.5 -apple-system,Segoe UI,Roboto,sans-serif;color:#64748b;margin-top:6px">${escapeHtml(item.altText ?? "")} · <a href="${escapeHtml(item.imageUrl)}" style="color:#64748b">download</a></div>
			</div>`
		: `<div style="margin:0 0 14px 0;padding:14px;border:1px dashed #cbd5e1;border-radius:8px;font:13px/1.5 -apple-system,Segoe UI,Roboto,sans-serif;color:#64748b">No image for this idea — the prompt below recreates it, or see the notes.</div>`;

	const prompt = item.imagePrompt
		? `<div style="margin:0 0 14px 0">
				<div style="font:600 12px/1.4 -apple-system,Segoe UI,Roboto,sans-serif;color:#475569;text-transform:uppercase;letter-spacing:.06em;margin-bottom:4px">Image prompt</div>
				<div style="font:13px/1.6 ui-monospace,SFMono-Regular,Menlo,monospace;color:#334155;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;padding:10px 12px;white-space:pre-wrap">${escapeHtml(item.imagePrompt)}</div>
			</div>`
		: "";

	const feedback = item.feedbackUrl
		? `<div style="margin:16px 0 0 0;padding-top:14px;border-top:1px solid #e2e8f0;font:13px/1.6 -apple-system,Segoe UI,Roboto,sans-serif;color:#475569">
				Was this idea useful? <a href="${escapeHtml(withVerdict(item.feedbackUrl, "good"))}" style="color:#15803d;font-weight:600;text-decoration:none">Good</a> · <a href="${escapeHtml(withVerdict(item.feedbackUrl, "bad"))}" style="color:#b91c1c;font-weight:600;text-decoration:none">Not good</a><br />
				<span style="color:#64748b">Tell the agent what to change and it follows the correction on future runs.</span>
			</div>`
		: "";

	return `
	<section style="margin:0 0 28px 0;padding:20px;border:1px solid #e2e8f0;border-radius:10px">
		<div style="font:600 12px/1.4 -apple-system,Segoe UI,Roboto,sans-serif;color:#6366f1;letter-spacing:.08em;text-transform:uppercase;margin-bottom:6px">Idea ${index + 1}</div>
		<h2 style="margin:0 0 8px 0;font:700 20px/1.35 -apple-system,Segoe UI,Roboto,sans-serif;color:#0f172a">${escapeHtml(item.topic)}</h2>
		<p style="margin:0 0 16px 0;font:14px/1.6 -apple-system,Segoe UI,Roboto,sans-serif;color:#475569">${escapeHtml(item.reason)}</p>
		${image}
		${prompt}
		${posts}
		<div style="font:600 12px/1.4 -apple-system,Segoe UI,Roboto,sans-serif;color:#475569;text-transform:uppercase;letter-spacing:.06em;margin:14px 0 6px 0">Sources</div>
		<ul style="margin:0;padding-left:18px;font:13px/1.6 -apple-system,Segoe UI,Roboto,sans-serif;color:#334155">${sources}</ul>
		${feedback}
	</section>`;
}

export function renderEmailHtml(payload: EmailPayload): string {
	const notes = payload.notes.length
		? `<section style="margin:0 0 24px 0;padding:14px 16px;background:#fffbeb;border:1px solid #fde68a;border-radius:8px">
				<div style="font:600 12px/1.4 -apple-system,Segoe UI,Roboto,sans-serif;color:#92400e;text-transform:uppercase;letter-spacing:.06em;margin-bottom:6px">Reviewer notes</div>
				<ul style="margin:0;padding-left:18px;font:13px/1.6 -apple-system,Segoe UI,Roboto,sans-serif;color:#78350f">${payload.notes
					.map((note) => `<li>${escapeHtml(note)}</li>`)
					.join("")}</ul>
			</section>`
		: "";

	return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /><title>${escapeHtml(emailSubject(payload))}</title></head>
<body style="margin:0;padding:24px 12px;background:#f1f5f9">
	<div style="max-width:640px;margin:0 auto">
		<div style="margin:0 0 20px 0">
			<h1 style="margin:0 0 4px 0;font:700 22px/1.3 -apple-system,Segoe UI,Roboto,sans-serif;color:#0f172a">Your content package</h1>
			<div style="font:14px/1.5 -apple-system,Segoe UI,Roboto,sans-serif;color:#64748b">${escapeHtml(payload.generatedAt)} · ${escapeHtml(payload.slot)} run · ready for review and manual publishing</div>
		</div>
		${notes}
		${payload.items.map(renderItemHtml).join("")}
		<div style="padding-top:12px;border-top:1px solid #e2e8f0;font:12px/1.6 -apple-system,Segoe UI,Roboto,sans-serif;color:#64748b">
			Image links expire in ${payload.linkTtlDays} days. Nothing has been published: copy, edit and post manually.
		</div>
	</div>
</body>
</html>`;
}

export function renderEmailText(payload: EmailPayload): string {
	const lines: string[] = [`Your content package — ${payload.generatedAt} (${payload.slot} run)`, ""];
	if (payload.notes.length) {
		lines.push("Reviewer notes:");
		for (const note of payload.notes) lines.push(`- ${note}`);
		lines.push("");
	}
	payload.items.forEach((item, index) => {
		lines.push(`${index + 1}. ${item.topic}`, `   Why: ${item.reason}`);
		if (item.imageUrl) lines.push(`   Image: ${item.imageUrl}`);
		if (item.imagePrompt) lines.push(`   Image prompt: ${item.imagePrompt}`);
		for (const post of item.posts) {
			lines.push("", `   [${post.label}]`, `   ${post.caption}`);
			if (post.hashtags.length) lines.push(`   ${formatHashtags(post.hashtags)}`);
		}
		lines.push("", "   Sources:");
		for (const source of item.sources) {
			lines.push(`   - ${source.title}${source.publishedAt ? ` (${source.publishedAt})` : ""}: ${source.url}`);
		}
		if (item.feedbackUrl) {
			lines.push("", `   Good idea: ${withVerdict(item.feedbackUrl, "good")}`, `   Not good: ${withVerdict(item.feedbackUrl, "bad")}`);
		}
		lines.push("");
	});
	lines.push(`Image links expire in ${payload.linkTtlDays} days. Nothing has been published.`);
	return lines.join("\n");
}

export function renderEmail(payload: EmailPayload): { subject: string; html: string; text: string } {
	return { subject: emailSubject(payload), html: renderEmailHtml(payload), text: renderEmailText(payload) };
}

/**
 * Schedule definitions and occurrence keys.
 *
 * Scheduler cron matches UTC, so the two IST runs are expressed as 03:30 and
 * 11:30 UTC. Keeping the conversion here (rather than inline in the agent)
 * makes it testable and documents the timezone decision in one place.
 */

export const TIMEZONE = "Asia/Kolkata";

/** IST 09:00 and 17:00 expressed in UTC cron, which the Scheduler evaluates. */
export const SCHEDULES = {
	morning: "30 3 * * *",
	evening: "30 11 * * *",
} as const;

export type RunSlot = keyof typeof SCHEDULES;
export type TriggerSlot = RunSlot | "manual";

/** `YYYY-MM-DD` in Asia/Kolkata for the given instant. */
export function localDateKey(now: Date): string {
	const parts = new Intl.DateTimeFormat("en-CA", {
		timeZone: TIMEZONE,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).formatToParts(now);
	const pick = (type: "year" | "month" | "day") => parts.find((part) => part.type === type)?.value ?? "00";
	return `${pick("year")}-${pick("month")}-${pick("day")}`;
}

/**
 * One key per scheduled occurrence, used as the `runs.slot_key` unique value so
 * a slot executes once even if the callback is retried.
 */
export function slotKey(slot: TriggerSlot, now: Date): string {
	const suffix = slot === "manual" ? `manual-${now.getTime()}` : slot;
	return `${localDateKey(now)}-${suffix}`;
}

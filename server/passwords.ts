import { Logger } from "./logger";

export const MAX_RUNNING_HASHES = 4;
export const MAX_WAITING_HASHES = 100;
const WARNING_INTERVAL_MS = 60 * 1000;

export class PasswordChecksBusy extends Error {
	constructor() {
		super("Too many password checks are waiting");
	}
}

let running = 0;
let lastWarning = 0;
const waiting: (() => void)[] = [];

function warnAboutFullQueue() {
	if (Date.now() - lastWarning < WARNING_INTERVAL_MS) return;
	lastWarning = Date.now();
	Logger.warn(`[AUTH] Refusing password checks, ${running} are running and ${waiting.length} are waiting`);
}

async function takeSlot(): Promise<void> {
	if (running < MAX_RUNNING_HASHES) {
		running++;
		return;
	}
	if (waiting.length >= MAX_WAITING_HASHES) {
		warnAboutFullQueue();
		throw new PasswordChecksBusy();
	}
	await new Promise<void>((resolve) => waiting.push(resolve));
}

function passSlotOn() {
	const next = waiting.shift();
	if (next) next();
	else running--;
}

export async function inPasswordSlot<Result>(work: () => Promise<Result>): Promise<Result> {
	await takeSlot();
	try {
		return await work();
	} finally {
		passSlotOn();
	}
}

export function verifyPassword(password: string, hash: string): Promise<boolean> {
	return inPasswordSlot(() => Bun.password.verify(password, hash));
}

export function hashPassword(password: string): Promise<string> {
	return inPasswordSlot(() => Bun.password.hash(password));
}

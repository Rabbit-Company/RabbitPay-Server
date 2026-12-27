import { describe, expect, test } from "bun:test";

const { SETTING_FIELDS, coerceSetting } = await import("../server/settings-schema");

describe("address settings", () => {
	// Nodemailer 11 refuses addresses it used to repair, and then no email goes out, so only plain addresses are kept.
	for (const key of ["email.from_address", "legal.contact_email"]) {
		test(`${key} takes only a plain address`, () => {
			const field = SETTING_FIELDS.find((entry) => entry.key === key)!;
			expect(field.email).toBe(true);
			expect(coerceSetting(field, " billing@example.com ")).toBe("billing@example.com");
			expect(coerceSetting(field, "")).toBe("");
			expect(coerceSetting(field, "RabbitPay <billing@example.com>")).toBeUndefined();
			expect(coerceSetting(field, "billing@example.com, other@example.com")).toBeUndefined();
			expect(coerceSetting(field, "billing@exa mple.com")).toBeUndefined();
			expect(coerceSetting(field, "billing")).toBeUndefined();
		});
	}
});

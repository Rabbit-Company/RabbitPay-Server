export const TURNSTILE_ACTIONS = {
	businessLogin: "business_login",
	businessRegister: "business_register",
	customerLoginEmail: "customer_login_email",
	passwordResetEmail: "password_reset_email",
} as const;

export type TurnstileAction = (typeof TURNSTILE_ACTIONS)[keyof typeof TURNSTILE_ACTIONS];

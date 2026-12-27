import Validate from "./validate";

export type CacheAdapter = "memory" | "file" | "redis";

export type BackupDestination = "local" | "s3" | "both";

export type RegistrationMode = "open" | "invite" | "closed";

export type VatStatus = "not_registered" | "registered";

export type DomainProvider = "disabled" | "manual" | "burrowgate" | "cloudflare";

export type ProxyPreset = "direct" | "nginx" | "burrowgate" | "cloudflare" | "aws" | "gcp" | "azure" | "vercel" | "development";

interface CacheScope {
	adapter: CacheAdapter;
	redis: {
		url: string;
		options: { connectionTimeout: number };
	};
	file: {
		path: string;
	};
}

export interface ServerSettings {
	server: {
		hostname: string;
		port: number;
		proxy: ProxyPreset;
		trusted_proxies: string;
		burrowgate_secret: string;
		public_url: string;
	};
	web: {
		enabled: boolean;
		path: string;
		landing_page: boolean;
		license_store_url: string;
		status_page_url: string;
	};
	domains: {
		provider: DomainProvider;
		target: string;
		cloudflare_api_token: string;
		cloudflare_zone_id: string;
		burrowgate_url: string;
		burrowgate_admin_token: string;
		burrowgate_site_id: string;
		burrowgate_origin: string;
		acme_email: string;
	};
	cache: {
		local: CacheScope;
		external: CacheScope;
	};
	metrics: {
		method: number;
		token: string;
		cache: number;
	};
	logging: {
		level: number;
	};
	backups: {
		enabled: boolean;
		destination: BackupDestination;
		interval_hours: number;
		keep: number;
		local_path: string;
		s3_bucket: string;
		s3_region: string;
		s3_endpoint: string;
		s3_prefix: string;
		s3_access_key_id: string;
		s3_secret_access_key: string;
	};
	access_logs: {
		online_days: number;
		archive: boolean;
		retention_years: number;
	};
	security: {
		session_ttl: number;
		credential_rate_limit: number;
		credential_rate_window: number;
		turnstile_enabled: boolean;
		turnstile_site_key: string;
		turnstile_secret_key: string;
	};
	registrations: {
		mode: RegistrationMode;
		max_accounts: number;
	};
	legal: {
		operator_name: string;
		address: string;
		register: string;
		registration_number: string;
		tax_number: string;
		vat_status: VatStatus;
		vat_number: string;
		contact_email: string;
		phone: string;
		business_only: boolean;
	};
	licensing: {
		enabled: boolean;
		free_transactions: number;
		free_emails: number;
		free_storage_gb: number;
		free_file_storage_gb: number;
		max_file_mb: number;
		free_employees: number;
	};
	payments: {
		allow_private_wallets: boolean;
	};
	invoices: {
		overdue_interval: number;
		recurring_interval: number;
		document_interval: number;
	};
	fiscal: {
		poll_interval: number;
		software_supplier_tax_number: number;
		software_supplier_name: string;
	};
	calls: {
		stun_urls: string;
		turn_urls: string;
		turn_secret: string;
		ring_seconds: number;
		livekit_urls: string;
		livekit_api_key: string;
		livekit_api_secret: string;
		max_group_people: number;
		camera_max_height: number;
		camera_max_frames_per_second: number;
		camera_max_kbps: number;
		screen_share_max_height: number;
		screen_share_max_frames_per_second: number;
		screen_share_max_kbps: number;
		recording_max_height: number;
		recording_max_frames_per_second: number;
		recording_max_video_kbps: number;
		recording_audio_kbps: number;
	};
	reports: {
		cooldown_minutes: number;
	};
	email: {
		enabled: boolean;
		host: string;
		port: number;
		secure: boolean;
		username: string;
		password: string;
		from_address: string;
		from_name: string;
		poll_interval: number;
		max_attempts: number;
		reminder_interval: number;
		body_retention_days: number;
	};
	webhooks: {
		poll_interval: number;
		timeout: number;
		max_attempts: number;
		allow_private_targets: boolean;
	};
	rates: {
		enabled: boolean;
		api_url: string;
		cache_seconds: number;
		ecb_url: string;
	};
	vies: {
		enabled: boolean;
		api_url: string;
		timeout: number;
	};
	registry: {
		enabled: boolean;
	};
	stripe: {
		enabled: boolean;
		api_url: string;
		checkout_expiry: number;
	};
	paypal: {
		enabled: boolean;
		api_url: string;
	};
	xmr: {
		enabled: boolean;
		confirmations: number;
		poll_interval: number;
		address_expiry: number;
	};
	eth: {
		enabled: boolean;
		backend: "etherscan" | "rpc";
		rpc_url: string;
		rpc_username: string;
		rpc_password: string;
		api_url: string;
		api_key: string;
		chain_id: number;
		confirmations: number;
		poll_interval: number;
		address_expiry: number;
	};
	btc: UtxoChainSettings;
	ltc: UtxoChainSettings;
	bch: UtxoChainSettings;
	doge: UtxoChainSettings;
}

export interface UtxoChainSettings {
	enabled: boolean;
	backend: "esplora" | "rpc";
	rpc_url: string;
	rpc_username: string;
	rpc_password: string;
	rpc_wallet: string;
	api_url: string;
	confirmations: number;
	poll_interval: number;
	address_expiry: number;
}

export const DEFAULT_SETTINGS: ServerSettings = {
	server: { hostname: "0.0.0.0", port: 8085, proxy: "direct", trusted_proxies: "", burrowgate_secret: "", public_url: "http://localhost:8085" },
	web: { enabled: true, path: "./web/dist", landing_page: true, license_store_url: "", status_page_url: "" },
	domains: {
		provider: "manual",
		target: "",
		cloudflare_api_token: "",
		cloudflare_zone_id: "",
		burrowgate_url: "",
		burrowgate_admin_token: "",
		burrowgate_site_id: "",
		burrowgate_origin: "",
		acme_email: "",
	},
	cache: {
		local: { adapter: "memory", redis: { url: "redis://localhost/", options: { connectionTimeout: 500 } }, file: { path: "./data/cache/local" } },
		external: { adapter: "memory", redis: { url: "redis://localhost/", options: { connectionTimeout: 2000 } }, file: { path: "./data/cache/external" } },
	},
	metrics: { method: 0, token: "none", cache: 5 },
	logging: { level: 4 },
	backups: {
		enabled: false,
		destination: "local",
		interval_hours: 24,
		keep: 14,
		local_path: "./data/backups",
		s3_bucket: "",
		s3_region: "",
		s3_endpoint: "",
		s3_prefix: "backups/",
		s3_access_key_id: "",
		s3_secret_access_key: "",
	},
	access_logs: { online_days: 90, archive: true, retention_years: 2 },
	security: {
		session_ttl: 3600,
		credential_rate_limit: 10,
		credential_rate_window: 900,
		turnstile_enabled: false,
		turnstile_site_key: "",
		turnstile_secret_key: "",
	},
	registrations: { mode: "open", max_accounts: 0 },
	legal: {
		operator_name: "",
		address: "",
		register: "",
		registration_number: "",
		tax_number: "",
		vat_status: "not_registered",
		vat_number: "",
		contact_email: "",
		phone: "",
		business_only: false,
	},
	licensing: { enabled: true, free_transactions: 50, free_emails: 100, free_storage_gb: 1, free_file_storage_gb: 10, max_file_mb: 5000, free_employees: 5 },
	payments: { allow_private_wallets: false },
	invoices: { overdue_interval: 300, recurring_interval: 300, document_interval: 60 },
	fiscal: { poll_interval: 30, software_supplier_tax_number: 0, software_supplier_name: "RabbitPay" },
	calls: {
		stun_urls: "stun:stun.cloudflare.com:3478",
		turn_urls: "",
		turn_secret: "",
		ring_seconds: 45,
		livekit_urls: "",
		livekit_api_key: "",
		livekit_api_secret: "",
		max_group_people: 50,
		camera_max_height: 1080,
		camera_max_frames_per_second: 30,
		camera_max_kbps: 3000,
		screen_share_max_height: 1080,
		screen_share_max_frames_per_second: 30,
		screen_share_max_kbps: 5000,
		recording_max_height: 1080,
		recording_max_frames_per_second: 60,
		recording_max_video_kbps: 5000,
		recording_audio_kbps: 64,
	},
	reports: { cooldown_minutes: 10 },
	email: {
		enabled: false,
		host: "smtp.example.com",
		port: 587,
		secure: false,
		username: "",
		password: "",
		from_address: "billing@example.com",
		from_name: "RabbitPay",
		poll_interval: 15,
		max_attempts: 5,
		reminder_interval: 900,
		body_retention_days: 90,
	},
	webhooks: { poll_interval: 15, timeout: 10, max_attempts: 5, allow_private_targets: false },
	rates: { enabled: true, api_url: "https://forex.rabbitmonitor.com", cache_seconds: 60, ecb_url: "https://www.ecb.europa.eu/stats/eurofxref" },
	vies: { enabled: true, api_url: "https://ec.europa.eu/taxation_customs/vies/rest-api", timeout: 20 },
	registry: { enabled: true },
	stripe: { enabled: false, api_url: "https://api.stripe.com", checkout_expiry: 86400 },
	paypal: { enabled: false, api_url: "https://api-m.paypal.com" },
	xmr: { enabled: false, confirmations: 10, poll_interval: 60, address_expiry: 3600 },
	eth: {
		enabled: false,
		backend: "etherscan",
		rpc_url: "http://127.0.0.1:8545",
		rpc_username: "",
		rpc_password: "",
		api_url: "https://api.etherscan.io/v2/api",
		api_key: "",
		chain_id: 1,
		confirmations: 12,
		poll_interval: 60,
		address_expiry: 3600,
	},
	btc: {
		enabled: false,
		backend: "esplora",
		rpc_url: "http://127.0.0.1:8332",
		rpc_username: "",
		rpc_password: "",
		rpc_wallet: "rabbitpay",
		api_url: "https://mempool.space/api",
		confirmations: 2,
		poll_interval: 60,
		address_expiry: 3600,
	},
	ltc: {
		enabled: false,
		backend: "esplora",
		rpc_url: "http://127.0.0.1:9332",
		rpc_username: "",
		rpc_password: "",
		rpc_wallet: "rabbitpay",
		api_url: "https://litecoinspace.org/api",
		confirmations: 6,
		poll_interval: 60,
		address_expiry: 3600,
	},
	bch: {
		enabled: false,
		backend: "rpc",
		rpc_url: "http://127.0.0.1:8332",
		rpc_username: "",
		rpc_password: "",
		rpc_wallet: "rabbitpay",
		api_url: "",
		confirmations: 6,
		poll_interval: 60,
		address_expiry: 3600,
	},
	doge: {
		enabled: false,
		backend: "rpc",
		rpc_url: "http://127.0.0.1:22555",
		rpc_username: "",
		rpc_password: "",
		rpc_wallet: "",
		api_url: "",
		confirmations: 20,
		poll_interval: 60,
		address_expiry: 3600,
	},
};

export type SettingValue = string | number | boolean;

export interface SettingField {
	key: string;
	label: string;
	hint?: string;
	kind: "text" | "number" | "boolean" | "choice" | "secret";
	choices?: { value: string; label: string }[];
	min?: number;
	max?: number;
	restart?: boolean;
	url?: boolean;
	/** A plain address such as billing@example.com. Nodemailer refuses anything else, such as a name in angle brackets. */
	email?: boolean;
}

export function isWebUrl(value: string): boolean {
	try {
		const parsed = new URL(value);
		return parsed.protocol === "https:" || parsed.protocol === "http:";
	} catch {
		return false;
	}
}

export interface SettingGroup {
	id: string;
	label: string;
	description: string;
	fields: SettingField[];
	testable?: boolean;
}

const CACHE_ADAPTERS = [
	{ value: "memory", label: "Memory" },
	{ value: "file", label: "File" },
	{ value: "redis", label: "Redis" },
];

function cacheFields(scope: "local" | "external"): SettingField[] {
	return [
		{ key: `cache.${scope}.adapter`, label: "Adapter", kind: "choice", choices: CACHE_ADAPTERS, restart: true },
		{ key: `cache.${scope}.file.path`, label: "File directory", hint: "Used by the file adapter", kind: "text", restart: true },
		{ key: `cache.${scope}.redis.url`, label: "Redis URL", hint: "redis://[username:password@]host[:port][/database]", kind: "secret", restart: true },
		{ key: `cache.${scope}.redis.options.connectionTimeout`, label: "Redis connection timeout", hint: "Milliseconds", kind: "number", min: 1, restart: true },
	];
}

function pollField(key: string, min: number, fallback: string): SettingField {
	return { key, label: "Poll interval", hint: `Seconds. Minimum ${min}. ${fallback}`, kind: "number", min, restart: true };
}

export const SETTING_GROUPS: SettingGroup[] = [
	{
		id: "reports",
		label: "Reports",
		description: "Users generate reports on request. Saved reports can be viewed and exported without recalculating them.",
		fields: [
			{
				key: "reports.cooldown_minutes",
				label: "Report generation cooldown",
				hint: "Minutes between successful generations of each report per company. Changing filters does not bypass this wait. Set 0 to allow immediate regeneration.",
				kind: "number",
				min: 0,
				max: 1440,
			},
		],
	},
	{
		id: "server",
		label: "Server",
		description: "Where this server listens and the address customers reach it on.",
		fields: [
			{ key: "server.hostname", label: "Hostname", hint: "0.0.0.0 listens on every interface, 127.0.0.1 only locally", kind: "text", restart: true },
			{ key: "server.port", label: "Port", kind: "number", min: 1, max: 65535, restart: true },
			{
				key: "server.proxy",
				label: "Client IP source",
				hint: "Drives the audit trail and the login rate limiter, so set it to match your proxy",
				kind: "choice",
				choices: [
					{ value: "direct", label: "Direct connection" },
					{ value: "nginx", label: "Nginx, Caddy or another reverse proxy" },
					{ value: "burrowgate", label: "BurrowGate" },
					{ value: "cloudflare", label: "Cloudflare" },
					{ value: "aws", label: "AWS load balancer" },
					{ value: "gcp", label: "Google Cloud load balancer" },
					{ value: "azure", label: "Azure Application Gateway" },
					{ value: "vercel", label: "Vercel" },
					{ value: "development", label: "Development, trusts every header. Never use in production" },
				],
				restart: true,
			},
			{
				key: "server.trusted_proxies",
				label: "Trusted proxies",
				hint: "IP addresses or CIDR ranges of your proxy, separated by commas. Forwarded headers from anyone else are ignored. Strongly recommended for Nginx and BurrowGate.",
				kind: "text",
				restart: true,
			},
			{
				key: "server.burrowgate_secret",
				label: "BurrowGate origin signing secret",
				hint: "From the BurrowGate site editor. When set with BurrowGate selected, every request must carry a valid BurrowGate signature and the signed client IP is used. Health checks, and /metrics while it has a metrics token, can still be reached directly.",
				kind: "secret",
				restart: true,
			},
			{ key: "server.public_url", label: "Public URL", hint: "Used in payment links, emails and checkout return links", kind: "text" },
			{
				key: "web.enabled",
				label: "Serve the web interface",
				hint: "Turn off for a headless server that only exposes the API",
				kind: "boolean",
				restart: true,
			},
			{ key: "web.path", label: "Web interface directory", hint: "Build it with bun run build:web", kind: "text", restart: true },
			{
				key: "web.landing_page",
				label: "Show the home page",
				hint: "Visitors who are not signed in see a page about RabbitPay at the public URL. Turn off to send them straight to sign in.",
				kind: "boolean",
			},
			{
				key: "web.license_store_url",
				label: "License store link",
				hint: "Where the Buy license keys button on the home page leads, for example https://rabbitpay.net/shop/rabbitpay. It opens in a new tab. Leave empty to hide the button.",
				kind: "text",
				url: true,
			},
			{
				key: "web.status_page_url",
				label: "Status page link",
				hint: "Where the Status link in the home page footer leads, for example https://status.rabbitpay.net. It opens in a new tab. Leave empty to hide the link.",
				kind: "text",
				url: true,
			},
		],
	},
	{
		id: "domains",
		label: "Store domains",
		description:
			"How online stores connect their own domain. Every mode first checks a TXT record that proves the merchant owns the domain. Automatic modes then create the routing and HTTPS certificate for it.",
		fields: [
			{
				key: "domains.provider",
				label: "Provisioning",
				kind: "choice",
				choices: [
					{ value: "manual", label: "Manual. RabbitPay checks DNS, you configure the proxy and certificate" },
					{ value: "burrowgate", label: "BurrowGate. Creates a site and a Let's Encrypt certificate for each domain" },
					{ value: "cloudflare", label: "Cloudflare for SaaS in front of BurrowGate" },
					{ value: "disabled", label: "Disabled" },
				],
			},
			{
				key: "domains.target",
				label: "DNS target",
				hint: "Hostname merchants point their CNAME record at, such as customers.example.com. Empty uses the host of the public URL.",
				kind: "text",
			},
			{
				key: "domains.cloudflare_api_token",
				label: "Cloudflare API token",
				hint: "Zone token with SSL and Certificates Edit on the SaaS zone",
				kind: "secret",
			},
			{ key: "domains.cloudflare_zone_id", label: "Cloudflare zone id", kind: "text" },
			{
				key: "domains.burrowgate_url",
				label: "BurrowGate URL",
				hint: "Address of the BurrowGate gateway, such as http://127.0.0.1. Only the scheme, host and port are used.",
				kind: "text",
				url: true,
			},
			{
				key: "domains.burrowgate_admin_token",
				label: "BurrowGate admin token",
				hint: "Needs permission to list, create and remove sites and manage their certificates",
				kind: "secret",
			},
			{
				key: "domains.burrowgate_site_id",
				label: "BurrowGate site id",
				hint: "The site that serves RabbitPay. Its private origin is reused for every store domain.",
				kind: "text",
			},
			{
				key: "domains.burrowgate_origin",
				label: "Private origin",
				hint: "Fallback origin, such as http://127.0.0.1:8085, when the site above cannot be read. Never the public URL.",
				kind: "text",
				url: true,
			},
			{ key: "domains.acme_email", label: "Let's Encrypt email", kind: "text" },
		],
	},
	{
		id: "licensing",
		label: "Licensing",
		description:
			"Every project gets free completed payments and document storage. License keys add payments, storage, file storage, employee seats or add-ons.",
		fields: [
			{
				key: "licensing.enabled",
				label: "Enforce license limits",
				hint: "When off, every project has unlimited payments and storage, plus white labeling",
				kind: "boolean",
			},
			{
				key: "licensing.free_transactions",
				label: "Free payments per month",
				hint: "Default for every project. You can override it per project.",
				kind: "number",
				min: 0,
			},
			{
				key: "licensing.free_emails",
				label: "Free emails per month",
				hint: "Emails to customers sent through this server's email server. Default for every project. You can override it per project.",
				kind: "number",
				min: 0,
			},
			{
				key: "licensing.free_storage_gb",
				label: "Included storage in GB",
				hint: "Default document storage included with every project. Storage license keys add more for a number of days.",
				kind: "number",
				min: 0,
			},
			{
				key: "licensing.free_file_storage_gb",
				label: "Included file storage in GB",
				hint: "File storage for ticket attachments that comes with a workforce license. File storage license keys add more for a number of days.",
				kind: "number",
				min: 0,
			},
			{
				key: "licensing.max_file_mb",
				label: "Largest file in MB",
				hint: "The highest file size limit a project can choose for its attachments. Each project starts at 25 MB.",
				kind: "number",
				min: 1,
			},
			{
				key: "licensing.free_employees",
				label: "Included employees",
				hint: "People a workforce license covers without employee seat keys. Seat keys add more for a number of days.",
				kind: "number",
				min: 0,
			},
		],
	},
	{
		id: "calls",
		label: "Calls",
		description:
			"Voice and video calls between two people connect directly from browser to browser. STUN lets them find each other, and TURN relays a call when a firewall blocks the direct connection. Group calls run through LiveKit media servers, which you host separately so that calls never load this server.",
		fields: [
			{
				key: "calls.stun_urls",
				label: "STUN servers",
				hint: "Separated by commas, such as stun:stun.cloudflare.com:3478. Leave empty to use none.",
				kind: "text",
			},
			{
				key: "calls.turn_urls",
				label: "TURN servers",
				hint: "Separated by commas, such as turn:turn.example.com:3478,turns:turn.example.com:5349. Leave empty to connect directly only.",
				kind: "text",
			},
			{
				key: "calls.turn_secret",
				label: "TURN shared secret",
				hint: "The static-auth-secret of coturn. Each call gets its own short-lived username and password derived from it.",
				kind: "secret",
			},
			{ key: "calls.ring_seconds", label: "Ringing time", hint: "Seconds before an unanswered call counts as missed", kind: "number", min: 10, max: 120 },
			{
				key: "calls.livekit_urls",
				label: "LiveKit media servers",
				hint: "WebSocket addresses separated by commas, such as wss://media1.example.com,wss://media2.example.com. A new group call goes to the server with the fewest people on it. Leave empty to turn group calls off.",
				kind: "text",
			},
			{ key: "calls.livekit_api_key", label: "LiveKit API key", hint: "The same key and secret must be configured on every media server", kind: "text" },
			{ key: "calls.livekit_api_secret", label: "LiveKit API secret", kind: "secret" },
			{ key: "calls.max_group_people", label: "Largest group call", hint: "People in one call", kind: "number", min: 2, max: 500 },
			{
				key: "calls.camera_max_height",
				label: "Highest camera resolution",
				hint: "Picture height in pixels, such as 360, 720 or 1080. Each person picks High, Medium or Low for their camera, and these limits cap all three.",
				kind: "number",
				min: 180,
				max: 2160,
			},
			{ key: "calls.camera_max_frames_per_second", label: "Highest camera frame rate", hint: "Frames per second", kind: "number", min: 1, max: 60 },
			{
				key: "calls.camera_max_kbps",
				label: "Highest camera bitrate",
				hint: "Kilobits per second. In a group call every viewer can receive this much from the media server for each camera shown large, and small tiles receive a lighter copy.",
				kind: "number",
				min: 100,
				max: 20000,
			},
			{
				key: "calls.screen_share_max_height",
				label: "Highest screen sharing resolution",
				hint: "Picture height in pixels, such as 720, 1080, 1440 or 2160 for 4K. Each person picks High, Medium or Low when they share, and these limits cap all three.",
				kind: "number",
				min: 360,
				max: 2160,
			},
			{
				key: "calls.screen_share_max_frames_per_second",
				label: "Highest screen sharing frame rate",
				hint: "Frames per second",
				kind: "number",
				min: 1,
				max: 60,
			},
			{
				key: "calls.screen_share_max_kbps",
				label: "Highest screen sharing bitrate",
				hint: "Kilobits per second. Every viewer receives this much from the media server, so it sets the bandwidth a shared screen costs per person watching.",
				kind: "number",
				min: 200,
				max: 50000,
			},
			{
				key: "calls.recording_max_height",
				label: "Highest recording resolution",
				hint: "Picture height in pixels at 16:9, such as 720, 1080, 1440 or 2160 for 4K. Each person picks the quality of their own recordings up to these limits. Recordings are encoded in the browser of the person recording, so high values need a fast computer.",
				kind: "number",
				min: 360,
				max: 2160,
			},
			{ key: "calls.recording_max_frames_per_second", label: "Highest recording frame rate", hint: "Frames per second", kind: "number", min: 5, max: 60 },
			{
				key: "calls.recording_max_video_kbps",
				label: "Highest recording video bitrate",
				hint: "Kilobits per second. 5000 is about 2.3 GB per hour and 50000 (50 Mbps) about 22 GB per hour, which counts toward the storage of the person recording.",
				kind: "number",
				min: 300,
				max: 100000,
			},
			{ key: "calls.recording_audio_kbps", label: "Recording audio bitrate", hint: "Kilobits per second", kind: "number", min: 24, max: 320 },
		],
	},
	{
		id: "security",
		label: "Security",
		description: "Login sessions and protection for sign in, registration and email links.",
		fields: [
			{ key: "security.session_ttl", label: "Session lifetime", hint: "Seconds. Refreshed on every request.", kind: "number", min: 60 },
			{ key: "security.credential_rate_limit", label: "Login attempts", hint: "Per client IP within the window below", kind: "number", min: 1, restart: true },
			{ key: "security.credential_rate_window", label: "Login attempt window", hint: "Seconds", kind: "number", min: 1, restart: true },
			{
				key: "security.turnstile_enabled",
				label: "Require Cloudflare Turnstile",
				hint: "Protects business sign in, registration, customer login emails and password reset emails. Add both keys before enabling.",
				kind: "boolean",
			},
			{
				key: "security.turnstile_site_key",
				label: "Turnstile site key",
				hint: "Allow the public hostname and any custom store domains in the Cloudflare widget",
				kind: "text",
			},
			{ key: "security.turnstile_secret_key", label: "Turnstile secret key", hint: "Private key used to verify every challenge", kind: "secret" },
		],
	},
	{
		id: "registrations",
		label: "Registrations",
		description: "Who can create an account on this server. The very first account can always be created and becomes the administrator.",
		fields: [
			{
				key: "registrations.mode",
				label: "New accounts",
				hint: "With invite codes, people invited to a project can still register with their invitation link.",
				kind: "choice",
				choices: [
					{ value: "open", label: "Anyone can register" },
					{ value: "invite", label: "Only with an invite code" },
					{ value: "closed", label: "Nobody can register" },
				],
			},
			{
				key: "registrations.max_accounts",
				label: "Maximum accounts",
				hint: "Registration closes once this many accounts exist, counting suspended ones. Set 0 for no limit.",
				kind: "number",
				min: 0,
			},
		],
	},
	{
		id: "legal",
		label: "Operator and legal",
		description:
			"Who runs this server. Shown on the public legal notice and used in the Terms of Service and Privacy Policy templates. Publish the documents themselves under Admin, Legal.",
		fields: [
			{ key: "legal.operator_name", label: "Operator name", hint: "The full legal name of the business, as registered", kind: "text" },
			{ key: "legal.address", label: "Registered address", hint: "Street, postal code, city and country", kind: "text" },
			{ key: "legal.register", label: "Business register", hint: "For example Slovenian Business Register (AJPES)", kind: "text" },
			{ key: "legal.registration_number", label: "Registration number", hint: "Matična številka in Slovenia", kind: "text" },
			{ key: "legal.tax_number", label: "Tax number", hint: "Davčna številka in Slovenia", kind: "text" },
			{
				key: "legal.vat_status",
				label: "VAT status",
				kind: "choice",
				choices: [
					{ value: "not_registered", label: "Not registered for VAT" },
					{ value: "registered", label: "Registered for VAT" },
				],
			},
			{ key: "legal.vat_number", label: "VAT number", hint: "Only when registered for VAT, for example SI12345678", kind: "text" },
			{
				key: "legal.contact_email",
				label: "Contact email",
				hint: "For customers, legal requests and data protection requests",
				kind: "text",
				email: true,
			},
			{ key: "legal.phone", label: "Phone", hint: "Optional", kind: "text" },
			{
				key: "legal.business_only",
				label: "Business customers only",
				hint: "People who register confirm that they act for a business. Consumer protection rules then do not apply to purchases.",
				kind: "boolean",
			},
		],
	},
	{
		id: "email",
		label: "Email",
		description: "The default SMTP server for invoices, reminders, receipts and invitations. White labeled projects can use their own.",
		fields: [
			{ key: "email.enabled", label: "Send email", kind: "boolean" },
			{ key: "email.host", label: "SMTP host", kind: "text" },
			{ key: "email.port", label: "SMTP port", hint: "465 with TLS on, or 587 with TLS off to use STARTTLS", kind: "number", min: 1, max: 65535 },
			{ key: "email.secure", label: "Implicit TLS", kind: "boolean" },
			{ key: "email.username", label: "Username", hint: "Leave empty if the server needs no login", kind: "text" },
			{ key: "email.password", label: "Password", kind: "secret" },
			{ key: "email.from_address", label: "From address", hint: "Only the address, such as billing@example.com, without a name", kind: "text", email: true },
			{ key: "email.from_name", label: "From name", kind: "text" },
			pollField("email.poll_interval", 5, "How often queued emails are sent."),
			{ key: "email.max_attempts", label: "Delivery attempts", kind: "number", min: 1 },
			{ key: "email.reminder_interval", label: "Reminder check interval", hint: "Seconds. Minimum 60.", kind: "number", min: 60, restart: true },
			{
				key: "email.body_retention_days",
				label: "Keep email content",
				hint: "Days. The text of delivered and failed emails is removed after this, the history of who was sent what stays. 0 keeps it forever.",
				kind: "number",
				min: 0,
			},
		],
	},
	{
		id: "invoices",
		label: "Invoices",
		description: "Background jobs for invoices.",
		fields: [
			{ key: "invoices.overdue_interval", label: "Overdue check interval", hint: "Seconds. Minimum 30.", kind: "number", min: 30, restart: true },
			{ key: "invoices.recurring_interval", label: "Recurring invoice interval", hint: "Seconds. Minimum 30.", kind: "number", min: 30, restart: true },
			{ key: "invoices.document_interval", label: "Document archive interval", hint: "Seconds. Minimum 30.", kind: "number", min: 30, restart: true },
		],
	},
	{
		id: "fiscal",
		label: "Fiscal verification",
		description: "Sending invoices paid in cash, by card or in crypto to the Slovenian Financial Administration (FURS).",
		fields: [
			pollField("fiscal.poll_interval", 10, "How often invoices waiting for FURS are sent again."),
			{
				key: "fiscal.software_supplier_tax_number",
				label: "Software supplier tax number",
				hint: "The Slovenian tax number of whoever supplies this RabbitPay installation. Sent to FURS when a business premise is registered. Leave 0 to send the name below instead.",
				kind: "number",
				min: 0,
				max: 99999999,
			},
			{
				key: "fiscal.software_supplier_name",
				label: "Software supplier name",
				hint: "Sent to FURS when there is no Slovenian tax number above.",
				kind: "text",
			},
		],
	},
	{
		id: "webhooks",
		label: "Webhooks",
		description: "Deliveries to the webhook URL of each project.",
		fields: [
			pollField("webhooks.poll_interval", 5, "How often queued deliveries are attempted."),
			{ key: "webhooks.timeout", label: "Timeout", hint: "Seconds to wait for the receiving server", kind: "number", min: 1 },
			{ key: "webhooks.max_attempts", label: "Delivery attempts", kind: "number", min: 1 },
			{
				key: "webhooks.allow_private_targets",
				label: "Allow private targets",
				hint: "Lets projects send webhooks to private and loopback addresses. Keep off in production.",
				kind: "boolean",
			},
		],
	},
	{
		id: "payments",
		label: "Payments",
		description: "Server wide switches. Each project still connects its own accounts and wallets.",
		fields: [
			{
				key: "payments.allow_private_wallets",
				label: "Allow private wallet addresses",
				hint: "Lets projects point Monero at a wallet RPC on a private address. Keep off when strangers can create projects.",
				kind: "boolean",
			},
			{ key: "rates.enabled", label: "Look up exchange rates", kind: "boolean" },
			{ key: "rates.api_url", label: "RabbitForex API", kind: "text" },
			{ key: "rates.cache_seconds", label: "Rate cache", hint: "Seconds a fetched rate is reused", kind: "number", min: 1 },
			{
				key: "rates.ecb_url",
				label: "ECB reference rates",
				hint: "Folder holding the ECB euro reference rate files. These rates convert VAT on foreign currency invoices into euros.",
				kind: "text",
			},
			{ key: "vies.enabled", label: "Check VAT numbers with VIES", kind: "boolean" },
			{ key: "vies.api_url", label: "VIES API", kind: "text" },
			{ key: "vies.timeout", label: "VIES timeout", hint: "Seconds", kind: "number", min: 1 },
			{
				key: "registry.enabled",
				label: "Slovenian company registry",
				hint: "Downloads the FURS taxpayer lists once a day so company names, addresses and tax numbers fill in automatically.",
				kind: "boolean",
			},
		],
	},
	{
		id: "stripe",
		label: "Stripe and PayPal",
		description: "Hosted card and PayPal checkouts.",
		fields: [
			{ key: "stripe.enabled", label: "Enable Stripe", kind: "boolean" },
			{ key: "stripe.api_url", label: "Stripe API", kind: "text" },
			{ key: "stripe.checkout_expiry", label: "Checkout link lifetime", hint: "Seconds", kind: "number", min: 60 },
			{ key: "paypal.enabled", label: "Enable PayPal", kind: "boolean" },
			{ key: "paypal.api_url", label: "PayPal API", hint: "https://api-m.sandbox.paypal.com while testing", kind: "text" },
		],
	},
	{
		id: "btc",
		label: "Bitcoin",
		description: "A payment address per invoice, watched on chain.",
		testable: true,
		fields: [
			{ key: "btc.enabled", label: "Enable Bitcoin", kind: "boolean" },
			{
				key: "btc.backend",
				label: "Chain source",
				kind: "choice",
				choices: [
					{ value: "esplora", label: "Esplora API" },
					{ value: "rpc", label: "Bitcoin Core RPC" },
				],
			},
			{ key: "btc.api_url", label: "Esplora API", kind: "text" },
			{ key: "btc.rpc_url", label: "RPC URL", kind: "text" },
			{ key: "btc.rpc_username", label: "RPC username", kind: "text" },
			{ key: "btc.rpc_password", label: "RPC password", kind: "secret" },
			{ key: "btc.rpc_wallet", label: "RPC wallet", kind: "text" },
			{ key: "btc.confirmations", label: "Confirmations", kind: "number", min: 0 },
			pollField("btc.poll_interval", 10, "How often the chain is checked."),
			{ key: "btc.address_expiry", label: "Address lifetime", hint: "Seconds", kind: "number", min: 60 },
		],
	},
	{
		id: "ltc",
		label: "Litecoin",
		description: "A payment address per invoice, watched on chain. Blocks come every 2.5 minutes, so 6 confirmations take about 15 minutes.",
		testable: true,
		fields: [
			{ key: "ltc.enabled", label: "Enable Litecoin", kind: "boolean" },
			{
				key: "ltc.backend",
				label: "Chain source",
				kind: "choice",
				choices: [
					{ value: "esplora", label: "Esplora API" },
					{ value: "rpc", label: "Litecoin Core RPC" },
				],
			},
			{ key: "ltc.api_url", label: "Esplora API", kind: "text" },
			{ key: "ltc.rpc_url", label: "RPC URL", kind: "text" },
			{ key: "ltc.rpc_username", label: "RPC username", kind: "text" },
			{ key: "ltc.rpc_password", label: "RPC password", kind: "secret" },
			{ key: "ltc.rpc_wallet", label: "RPC wallet", kind: "text" },
			{ key: "ltc.confirmations", label: "Confirmations", kind: "number", min: 0 },
			pollField("ltc.poll_interval", 10, "How often the chain is checked."),
			{ key: "ltc.address_expiry", label: "Address lifetime", hint: "Seconds", kind: "number", min: 60 },
		],
	},
	{
		id: "bch",
		label: "Bitcoin Cash",
		description:
			"A payment address per invoice, watched through your own Bitcoin Cash Node with a watch-only wallet. Blocks come every 10 minutes, so 6 confirmations take about an hour.",
		testable: true,
		fields: [
			{ key: "bch.enabled", label: "Enable Bitcoin Cash", kind: "boolean" },
			{ key: "bch.rpc_url", label: "RPC URL", kind: "text" },
			{ key: "bch.rpc_username", label: "RPC username", kind: "text" },
			{ key: "bch.rpc_password", label: "RPC password", kind: "secret" },
			{ key: "bch.rpc_wallet", label: "RPC wallet", kind: "text" },
			{ key: "bch.confirmations", label: "Confirmations", kind: "number", min: 0 },
			pollField("bch.poll_interval", 10, "How often the chain is checked."),
			{ key: "bch.address_expiry", label: "Address lifetime", hint: "Seconds", kind: "number", min: 60 },
		],
	},
	{
		id: "doge",
		label: "Dogecoin",
		description:
			"A payment address per invoice, watched through your own Dogecoin Core node. Blocks come every minute, so 20 confirmations take about 20 minutes.",
		testable: true,
		fields: [
			{ key: "doge.enabled", label: "Enable Dogecoin", kind: "boolean" },
			{ key: "doge.rpc_url", label: "RPC URL", kind: "text" },
			{ key: "doge.rpc_username", label: "RPC username", kind: "text" },
			{ key: "doge.rpc_password", label: "RPC password", kind: "secret" },
			{ key: "doge.rpc_wallet", label: "RPC wallet", hint: "Leave empty for Dogecoin Core 1.14, which has a single wallet", kind: "text" },
			{ key: "doge.confirmations", label: "Confirmations", kind: "number", min: 0 },
			pollField("doge.poll_interval", 10, "How often the chain is checked."),
			{ key: "doge.address_expiry", label: "Address lifetime", hint: "Seconds", kind: "number", min: 60 },
		],
	},
	{
		id: "eth",
		label: "Ethereum",
		description: "Native ETH only.",
		testable: true,
		fields: [
			{ key: "eth.enabled", label: "Enable Ethereum", kind: "boolean" },
			{
				key: "eth.backend",
				label: "Chain source",
				kind: "choice",
				choices: [
					{ value: "etherscan", label: "Etherscan compatible API" },
					{ value: "rpc", label: "Node JSON-RPC" },
				],
			},
			{ key: "eth.api_url", label: "Etherscan API", kind: "text" },
			{ key: "eth.api_key", label: "Etherscan API key", hint: "Etherscan needs one, also on its free plan. Blockscout does not.", kind: "secret" },
			{ key: "eth.rpc_url", label: "RPC URL", kind: "text" },
			{ key: "eth.rpc_username", label: "RPC username", kind: "text" },
			{ key: "eth.rpc_password", label: "RPC password", kind: "secret" },
			{ key: "eth.chain_id", label: "Chain id", hint: "1 is mainnet, 11155111 is Sepolia", kind: "number", min: 1 },
			{ key: "eth.confirmations", label: "Confirmations", kind: "number", min: 0 },
			pollField("eth.poll_interval", 10, "How often the chain is checked."),
			{ key: "eth.address_expiry", label: "Address lifetime", hint: "Seconds", kind: "number", min: 60 },
		],
	},
	{
		id: "xmr",
		label: "Monero",
		description: "Each project runs its own view-only monero-wallet-rpc.",
		fields: [
			{ key: "xmr.enabled", label: "Enable Monero", kind: "boolean" },
			{ key: "xmr.confirmations", label: "Confirmations", kind: "number", min: 0 },
			pollField("xmr.poll_interval", 10, "How often wallets are checked."),
			{ key: "xmr.address_expiry", label: "Subaddress lifetime", hint: "Seconds", kind: "number", min: 60 },
		],
	},
	{
		id: "backups",
		label: "Backups",
		description:
			"Automatic compressed snapshots of the SQLite database, taken while the server runs. PostgreSQL and MySQL need their own backup tooling. Back up RABBITPAY_MASTER_KEY separately, without it the encrypted credentials in a backup cannot be read.",
		fields: [
			{ key: "backups.enabled", label: "Automatic backups", kind: "boolean" },
			{
				key: "backups.destination",
				label: "Destination",
				kind: "choice",
				choices: [
					{ value: "local", label: "Directory" },
					{ value: "s3", label: "S3 compatible storage" },
					{ value: "both", label: "Directory and S3" },
				],
			},
			{ key: "backups.interval_hours", label: "Interval", hint: "Hours between backups", kind: "number", min: 1, max: 720 },
			{ key: "backups.keep", label: "Backups to keep", hint: "Older backups are deleted from each destination", kind: "number", min: 1, max: 10000 },
			{
				key: "backups.local_path",
				label: "Directory",
				hint: "A mounted NFS or SMB share keeps backups off this machine. Relative paths start at the server directory.",
				kind: "text",
			},
			{ key: "backups.s3_bucket", label: "S3 bucket", kind: "text" },
			{ key: "backups.s3_region", label: "S3 region", kind: "text" },
			{
				key: "backups.s3_endpoint",
				label: "S3 endpoint",
				hint: "Leave empty for AWS. Needed for Cloudflare R2, Backblaze B2, MinIO and similar.",
				kind: "text",
			},
			{ key: "backups.s3_prefix", label: "S3 key prefix", kind: "text" },
			{ key: "backups.s3_access_key_id", label: "S3 access key id", kind: "text" },
			{ key: "backups.s3_secret_access_key", label: "S3 secret access key", kind: "secret" },
		],
	},
	{
		id: "access-logs",
		label: "Access logs",
		description:
			"Every permission check on a project is recorded with the account, IP address and user agent. Recent entries stay in the database, older ones move to encrypted and compressed archives in document storage.",
		fields: [
			{
				key: "access_logs.online_days",
				label: "Days in the database",
				hint: "Entries older than this move to archives. 90 days keeps three months ready for investigation.",
				kind: "number",
				min: 7,
				max: 3650,
			},
			{
				key: "access_logs.archive",
				label: "Archive older entries",
				hint: "When off, entries stay in the database until the retention period ends.",
				kind: "boolean",
			},
			{
				key: "access_logs.retention_years",
				label: "Retention",
				hint: "Years after the end of the calendar year in which an entry was recorded. Slovenian ZVOP-2 sets 2 years and allows up to 5 when a risk assessment justifies it. Entries and archives are then deleted.",
				kind: "number",
				min: 0,
				max: 5,
			},
		],
	},
	{
		id: "cache-local",
		label: "Local cache",
		description: "The fast first cache layer.",
		fields: cacheFields("local"),
	},
	{
		id: "cache-external",
		label: "Shared cache",
		description: "Login sessions live here. Use Redis when running more than one instance.",
		fields: cacheFields("external"),
	},
	{
		id: "observability",
		label: "Logging and metrics",
		description: "What the server logs and exposes at /metrics.",
		fields: [
			{
				key: "logging.level",
				label: "Log level",
				kind: "choice",
				choices: [
					{ value: "0", label: "Error" },
					{ value: "1", label: "Warning" },
					{ value: "2", label: "Audit" },
					{ value: "3", label: "Info" },
					{ value: "4", label: "HTTP" },
					{ value: "5", label: "Debug" },
					{ value: "6", label: "Verbose" },
					{ value: "7", label: "Everything" },
				],
			},
			{
				key: "metrics.method",
				label: "Metrics",
				hint: "Basic counts and times requests, Detailed adds timings per route, Full adds database timings",
				kind: "choice",
				choices: [
					{ value: "0", label: "Disabled" },
					{ value: "1", label: "Basic" },
					{ value: "2", label: "Detailed" },
					{ value: "3", label: "Full" },
				],
				restart: true,
			},
			{ key: "metrics.token", label: "Metrics token", hint: "none leaves /metrics open", kind: "secret" },
			{ key: "metrics.cache", label: "Metrics refresh", hint: "Seconds", kind: "number", min: 1, restart: true },
		],
	},
];

export const SETTING_FIELDS: SettingField[] = SETTING_GROUPS.flatMap((group) => group.fields);

const FIELD_BY_KEY = new Map(SETTING_FIELDS.map((field) => [field.key, field]));

export function settingField(key: string): SettingField | undefined {
	return FIELD_BY_KEY.get(key);
}

const NUMERIC_CHOICES = new Set(["logging.level", "metrics.method"]);

export function readPath(source: unknown, key: string): unknown {
	let node: unknown = source;
	for (const part of key.split(".")) {
		if (node === null || typeof node !== "object") return undefined;
		node = (node as Record<string, unknown>)[part];
	}
	return node;
}

export function writePath(target: object, key: string, value: SettingValue) {
	const parts = key.split(".");
	let node = target as Record<string, unknown>;
	for (const part of parts.slice(0, -1)) {
		if (node[part] === null || typeof node[part] !== "object") node[part] = {};
		node = node[part] as Record<string, unknown>;
	}
	node[parts[parts.length - 1]] = value;
}

export function coerceSetting(field: SettingField, raw: unknown): SettingValue | undefined {
	switch (field.kind) {
		case "boolean":
			return typeof raw === "boolean" ? raw : undefined;
		case "number": {
			const value = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
			if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
			if (field.min !== undefined && value < field.min) return undefined;
			if (field.max !== undefined && value > field.max) return undefined;
			return value;
		}
		case "choice": {
			const value = String(raw);
			if (!field.choices?.some((choice) => choice.value === value)) return undefined;
			return NUMERIC_CHOICES.has(field.key) ? Number(value) : value;
		}
		case "text":
		case "secret": {
			if (typeof raw !== "string" || raw.length > 2000) return undefined;
			const value = raw.trim();
			if (field.url && value !== "" && !isWebUrl(value)) return undefined;
			if (field.email && value !== "" && !Validate.email(value)) return undefined;
			return value;
		}
	}
}

export function settingValues(source: ServerSettings): Record<string, SettingValue> {
	const values: Record<string, SettingValue> = {};
	for (const field of SETTING_FIELDS) {
		const value = readPath(source, field.key);
		if (value !== undefined) values[field.key] = value as SettingValue;
	}
	return values;
}

(function () {
	"use strict";

	var origin = (function () {
		var current = document.currentScript;
		if (current && current.src) {
			var parsed = document.createElement("a");
			parsed.href = current.src;
			return parsed.protocol + "//" + parsed.host;
		}
		return window.location.origin;
	})();

	var THEMES = { light: true, dark: true, auto: true };

	function themeQuery(theme) {
		if (!theme) return "";
		if (!THEMES[theme]) throw new Error('RabbitPay: theme must be "light", "dark" or "auto"');
		return "theme=" + theme;
	}

	function payUrl(invoice, theme) {
		var themed = themeQuery(theme);
		return origin + "/pay/" + encodeURIComponent(invoice) + "?embed=1" + (themed ? "&" + themed : "");
	}

	var SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

	function buyUrl(settings) {
		if (!settings.product || !SLUG.test(settings.product)) throw new Error('RabbitPay: a product web address such as "my-product" is required');
		if (settings.store && !SLUG.test(settings.store)) throw new Error('RabbitPay: the store must be its web address, such as "my-store"');

		var path = (settings.store ? "/shop/" + settings.store : "") + "/embed/" + settings.product;
		var query = [];
		var quantity = Number(settings.quantity);
		if (Number.isInteger(quantity) && quantity > 1) query.push("quantity=" + quantity);
		if (settings.variant) {
			if (typeof settings.variant !== "string" || settings.variant.length > 64) throw new Error("RabbitPay: the variant must be its SKU");
			query.push("variant=" + encodeURIComponent(settings.variant));
		}
		query.push("lang=" + encodeURIComponent(settings.language || "en"));
		if (settings.currency) {
			if (!/^[A-Za-z]{3}$/.test(settings.currency)) throw new Error('RabbitPay: the currency must be a code such as "USD"');
			query.push("currency=" + settings.currency.toUpperCase());
		}
		if (settings.theme) query.push(themeQuery(settings.theme));
		return origin + path + (query.length ? "?" + query.join("&") : "");
	}

	function donateUrl(page, settings) {
		var query = ["embed=1"];
		if (settings.language) query.push("lang=" + encodeURIComponent(settings.language));
		if (settings.theme) query.push(themeQuery(settings.theme));
		return origin + "/donate/" + encodeURIComponent(page) + "?" + query.join("&");
	}

	function styleOnce() {
		if (document.getElementById("rabbitpay-embed-style")) return;

		var style = document.createElement("style");
		style.id = "rabbitpay-embed-style";
		style.textContent = [
			".rabbitpay-overlay{position:fixed;inset:0;background:rgba(10,12,16,.6);display:flex;align-items:center;justify-content:center;padding:16px;z-index:2147483000}",
			".rabbitpay-frame{width:100%;max-width:460px;height:min(760px,92vh);border:0;border-radius:14px;background:#fff;box-shadow:0 12px 40px rgba(0,0,0,.3)}",
			".rabbitpay-frame-wide{max-width:540px;height:min(860px,94vh)}",
			".rabbitpay-frame-dark{background:#101215}",
			".rabbitpay-close{position:absolute;top:14px;right:18px;font:inherit;font-size:28px;line-height:1;background:none;border:0;color:#fff;cursor:pointer}",
			".rabbitpay-button{display:inline-flex;align-items:center;gap:.4rem;padding:.6rem 1.1rem;border-radius:8px;border:0;background:#4f46e5;color:#fff;font:inherit;font-weight:600;cursor:pointer}",
		].join("");
		document.head.appendChild(style);
	}

	function open(invoice, options) {
		if (!invoice) throw new Error("RabbitPay: an invoice id is required");
		var settings = options || {};
		return overlayFor(payUrl(invoice, settings.theme), "Payment", false, settings);
	}

	function buy(options) {
		var settings = options || {};
		var closeOnPaid = settings.closeOnPaid === true;
		var merged = {};
		for (var key in settings) merged[key] = settings[key];
		merged.closeOnPaid = closeOnPaid;
		return overlayFor(buyUrl(settings), "Checkout", true, merged);
	}

	function donate(page, options) {
		if (!page) throw new Error("RabbitPay: a donation page id is required");
		var settings = options || {};
		var merged = {};
		for (var key in settings) merged[key] = settings[key];
		// The thank-you message stays open until the donor closes it.
		merged.closeOnPaid = settings.closeOnPaid === true;
		return overlayFor(donateUrl(page, settings), "Donation", true, merged);
	}

	function overlayFor(url, title, wide, settings) {
		styleOnce();

		var overlay = document.createElement("div");
		overlay.className = "rabbitpay-overlay";

		var frame = document.createElement("iframe");
		// The frame shows its own background until the checkout loads, so a dark checkout does not flash white first.
		var dark = settings.theme === "dark" || (settings.theme === "auto" && window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
		frame.className = "rabbitpay-frame" + (wide ? " rabbitpay-frame-wide" : "") + (dark ? " rabbitpay-frame-dark" : "");
		frame.src = url;
		frame.setAttribute("title", title);
		frame.setAttribute("allow", "clipboard-write");

		var close = document.createElement("button");
		close.className = "rabbitpay-close";
		close.setAttribute("aria-label", "Close");
		close.innerHTML = "&times;";

		var trusted = origin;
		var readySeen = false;

		function shut(reason) {
			if (!overlay.parentNode) return;
			overlay.parentNode.removeChild(overlay);
			document.removeEventListener("keydown", onKey);
			window.removeEventListener("message", onMessage);
			if (typeof settings.onClose === "function") settings.onClose(reason);
		}

		function onKey(event) {
			if (event.key === "Escape") shut("dismissed");
		}

		function onMessage(event) {
			if (event.source !== frame.contentWindow || !event.data || event.data.source !== "rabbitpay") return;

			// A store on its own domain answers there, so the checkout's first message names the origin to trust.
			if (event.data.type === "ready" && !readySeen) {
				readySeen = true;
				trusted = event.origin;
				return;
			}
			if (event.origin !== trusted && event.origin !== origin) return;

			if (event.data.type === "ordered" && typeof settings.onOrder === "function") {
				settings.onOrder({
					invoice: event.data.invoice,
					reference: event.data.reference,
					total_amount: event.data.total_amount,
					currency: event.data.currency,
				});
			}

			if (event.data.type === "paid") {
				if (typeof settings.onPaid === "function") settings.onPaid(event.data.invoice);
				if (settings.closeOnPaid !== false)
					setTimeout(function () {
						shut("paid");
					}, 1500);
			}
		}

		close.addEventListener("click", function () {
			shut("dismissed");
		});

		document.addEventListener("keydown", onKey);
		window.addEventListener("message", onMessage);

		overlay.appendChild(frame);
		overlay.appendChild(close);
		document.body.appendChild(overlay);

		return { close: shut };
	}

	function mount(element) {
		if (element.getAttribute("data-rabbitpay-ready")) return;

		var invoice = element.getAttribute("data-rabbitpay-invoice");
		var product = element.getAttribute("data-rabbitpay-product");
		var donation = element.getAttribute("data-rabbitpay-donation");
		if (!invoice && !product && !donation) return;

		element.setAttribute("data-rabbitpay-ready", "1");
		styleOnce();

		var label = element.getAttribute("data-rabbitpay-label") || (invoice ? "Pay now" : donation ? "Donate" : "Buy now");
		var button = document.createElement("button");
		button.type = "button";
		button.className = "rabbitpay-button";
		button.textContent = label;
		button.addEventListener("click", function () {
			var theme = element.getAttribute("data-rabbitpay-theme") || undefined;
			if (invoice) {
				open(invoice, { theme: theme });
				return;
			}
			if (donation) {
				donate(donation, { theme: theme, language: element.getAttribute("data-rabbitpay-language") || undefined });
				return;
			}
			buy({
				store: element.getAttribute("data-rabbitpay-store") || undefined,
				product: product,
				quantity: element.getAttribute("data-rabbitpay-quantity") || undefined,
				variant: element.getAttribute("data-rabbitpay-variant") || undefined,
				language: element.getAttribute("data-rabbitpay-language") || undefined,
				currency: element.getAttribute("data-rabbitpay-currency") || undefined,
				theme: theme,
			});
		});

		element.appendChild(button);
	}

	function scan() {
		var targets = document.querySelectorAll("[data-rabbitpay-invoice], [data-rabbitpay-product], [data-rabbitpay-donation]");
		for (var index = 0; index < targets.length; index++) mount(targets[index]);
	}

	window.RabbitPay = { open: open, buy: buy, donate: donate, scan: scan, origin: origin };

	if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", scan);
	else scan();
})();

# Protect your account

Two-factor authentication adds a second step after your password, so a stolen password alone does not open your invoices and your customers' data. Setting it up takes three minutes.

## Open Account security

1. Press your email address in the top right corner.
2. Choose **Account security**.

   ![The account menu, with Account security at the top](https://cdn.rabbitpay.net/help/en/dark/getting-started/secure-your-account/open-account-security.webp)

## Set up an authenticator app

An authenticator app shows a new 6-digit code every 30 seconds. Install one on your phone first, for example Aegis, 2FAS or Google Authenticator. They are free.

1. Under **Authenticator app**, press **Set up authenticator app**.

   ![The Authenticator app card](https://cdn.rabbitpay.net/help/en/dark/getting-started/secure-your-account/set-up-authenticator.webp)

2. Open the app on your phone, add a new account and scan the QR code on the screen. If you cannot scan it, press **Copy secret** and type or paste the secret into the app.

   ![The QR code and the secret for setting up by hand](https://cdn.rabbitpay.net/help/en/dark/getting-started/secure-your-account/scan-code.webp)

3. Enter your RabbitPay **Password** and the 6-digit **Authenticator code** the app shows now.
4. Press **Connect authenticator app**.

   ![The password and the code, ready to confirm](https://cdn.rabbitpay.net/help/en/dark/getting-started/secure-your-account/confirm-code.webp)

The setup expires after 10 minutes. If it does, press **Set up authenticator app** again and scan the new code.

## Save your recovery codes

Right after you connect the app, RabbitPay shows ten recovery codes. Each one works once in place of a code from your phone.

![The recovery codes, shown only once](https://cdn.rabbitpay.net/help/en/dark/getting-started/secure-your-account/recovery-codes.webp)

1. Press **Copy all recovery codes**.
2. Paste them into your password manager, or print them and keep the paper somewhere safe.

> **Important:** The codes are shown only this one time. If you lose your phone and have no recovery codes, you cannot sign in. Save them before you leave the page.

The card at the top now says **Enabled**.

![Two-factor authentication is switched on](https://cdn.rabbitpay.net/help/en/dark/getting-started/secure-your-account/enabled.webp)

## Sign in with your second step

1. Enter your **Email** and **Password** and press **Sign in**, as always.
2. Enter the code from your app under **Authenticator or recovery code**.
3. Press **Sign in** again.

   ![The sign-in form asking for the code](https://cdn.rabbitpay.net/help/en/dark/getting-started/secure-your-account/sign-in-code.webp)

No phone at hand? Enter one of your recovery codes in the same field. That code is then used up.

## Add a security key

A security key is the strongest second step. It can be a hardware key such as a YubiKey, or a passkey kept by your phone, computer or password manager. You can add several.

1. On **Account security**, find **Security keys**.
2. Give the key a **Name** that tells you which one it is, and enter your **Password**.
3. Press **Add security key** and follow what your browser asks, for example touching the key or using your fingerprint.

   ![Naming a new security key](https://cdn.rabbitpay.net/help/en/dark/getting-started/secure-your-account/add-security-key.webp)

The key appears in the list, with the date it was added and when it was last used.

![The security key in the list](https://cdn.rabbitpay.net/help/en/dark/getting-started/secure-your-account/security-key-added.webp)

From now on RabbitPay asks for the key right after your password. Press **Use security key** if the request does not appear by itself. You can still type a code from your app instead.

## Replace your recovery codes

Do this when you have used several codes, or when you think someone else has seen them.

1. On **Account security**, find **Replace recovery codes**.
2. Enter a current **Authenticator code**, or leave the field empty to confirm with your security key.
3. Press **Generate new recovery codes** and save the new ones. The old codes stop working at once.

## Remove a second step

- **Remove** next to a security key removes that key.
- **Remove authenticator app** disconnects the app. Codes from it stop working.
- **Disable two-factor authentication** removes every key, the app and the recovery codes, so you sign in with only your password again.

![The whole Account security page with two-factor authentication on](https://cdn.rabbitpay.net/help/en/dark/getting-started/secure-your-account/account-security.webp)

## Change your password

1. On **Account security**, find **Password**.
2. Enter your **Current password**, then the **New password** twice.
3. If two-factor authentication is on, enter a code from your app, or leave the field empty to confirm with your security key.
4. Press **Change password**.

   ![The Password card](https://cdn.rabbitpay.net/help/en/dark/getting-started/secure-your-account/change-password.webp)

You stay signed in on this device. Every other device is signed out, and RabbitPay emails you that the password was changed. If you no longer know your password, see [Forgot your password](getting-started/create-account#forgot-your-password).

## Allow sign-in only from certain IP addresses

If you always work from places with a static IP address, such as your home and your office, you can block sign-in from everywhere else. Ask your internet provider if you are not sure whether your address is static.

1. On **Account security**, find **Allowed IP addresses**.
2. Press **Add my current IP**.

   ![The Allowed IP addresses card with the button for your current IP address](https://cdn.rabbitpay.net/help/en/dark/getting-started/secure-your-account/add-current-ip.webp)

3. To add another place, enter its **IP address or range** and press **Add**. A range such as 203.0.113.0/24 covers a whole network.

   ![A range for the office, ready to add](https://cdn.rabbitpay.net/help/en/dark/getting-started/secure-your-account/add-ip-range.webp)

4. Enter your **Password**, and a code from your app if two-factor authentication is on.
5. Press **Save allowed IP addresses**.

   ![Both addresses on the list, with the password and the code filled in](https://cdn.rabbitpay.net/help/en/dark/getting-started/secure-your-account/save-allowed-ips.webp)

The list must include the IP address you are using now, so you cannot lock yourself out while saving. Devices that are already signed in stay signed in, and API keys keep working.

![The allowlist is switched on and marks where you are now](https://cdn.rabbitpay.net/help/en/dark/getting-started/secure-your-account/allowed-ips-enabled.webp)

To allow sign-in from anywhere again, remove every address and save the empty list.

### Sign in from somewhere else

1. Sign in with your email and password as always. RabbitPay blocks the sign-in and, if the password was correct, emails you a link.

   ![The sign-in page says that sign-in is not allowed from this IP address](https://cdn.rabbitpay.net/help/en/dark/getting-started/secure-your-account/sign-in-blocked.webp)

2. Open the link and press **Allow for 24 hours**, or **Always allow** if you will use this connection again. You can open it on another device, such as your phone.

   ![Choosing how long the new IP address is allowed](https://cdn.rabbitpay.net/help/en/dark/getting-started/secure-your-account/allow-ip.webp)

3. Go back to the device you were signing in on and sign in again.

   ![The temporary address on the list, with the time it expires](https://cdn.rabbitpay.net/help/en/dark/getting-started/secure-your-account/temporary-ip.webp)

> **Important:** The email is only sent when someone enters the right password. If it was not you, do not open the link and [change your password](getting-started/secure-your-account#change-your-password) right away.

The page shows the same message for a wrong password, so that nobody can use it to guess yours. If no email arrives, check your password and try again. We send at most 5 links an hour.

If you cannot open your email, the administrator of the server can clear the list for you.

## Download your data

Under **Your data**, **Download my data** saves a copy of the personal data kept about your account: your profile, security settings, accepted terms, project memberships and activity logs. Invoices and other business records are exported from each project instead.

import { Logger } from "../logger";
import { litecoinChain } from "../crypto/chains";
import { isEnabled, watchAddresses } from "../payments/litecoin";

namespace TaskLitecoin {
	let running = false;

	export async function run() {
		if (!isEnabled() || running) return;

		running = true;
		try {
			const result = await watchAddresses(litecoinChain());
			if (result.checked > 0) Logger.debug(`[LTC] Checked ${result.checked} addresses, credited ${result.credited} payments`);
		} catch (err) {
			Logger.error(`[LTC] Watch cycle failed: ${err}`);
		} finally {
			running = false;
		}
	}
}

export default TaskLitecoin;

import { Logger } from "../logger";
import { utxoChain } from "../crypto/chains";
import { isEnabled, watchAddresses } from "../payments/utxo";
import type { UtxoCoin, UtxoProcessor } from "../crypto/coins";

/** Watches the payment addresses of a Bitcoin-like coin. Bitcoin keeps its own task, every other such coin runs through this one. */
namespace TaskUtxo {
	const running = new Set<UtxoProcessor>();

	export async function run(coin: UtxoCoin) {
		if (!isEnabled(coin) || running.has(coin.processor)) return;

		running.add(coin.processor);
		try {
			const result = await watchAddresses(coin, utxoChain(coin));
			if (result.checked > 0) Logger.debug(`[${coin.ticker}] Checked ${result.checked} addresses, credited ${result.credited} payments`);
		} catch (err) {
			Logger.error(`[${coin.ticker}] Watch cycle failed: ${err}`);
		} finally {
			running.delete(coin.processor);
		}
	}
}

export default TaskUtxo;

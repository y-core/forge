import { describeAuthStoreConformance } from "./auth-stores";
import { openD1AuthStores } from "./auth-stores.fixture";

describeAuthStoreConformance("forge's D1 auth stores", () => openD1AuthStores(), { issuer: true });

/* dead-code-allow: unreachable-file — bases.test.ts lints the app's `src` directory whole */
// Planted: a controller importing another controller (APP_ARCHITECTURE.md §2b).
import { accountPage } from "./account";

export const homePage = (): string => accountPage();

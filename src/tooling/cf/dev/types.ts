/** What forge cf deploy reads of the arguments it passes to wrangler. @internal */
export interface WranglerDeployArgs {
  config: string | undefined;
  /** Every `--config`/`-c` value, in the order given. */
  configs: string[];
  /** The `--env`/`-e` wrangler selects, last one winning. */
  env: string | undefined;
  defines: string[];
  aliases: string[];
  vars: string[];
  assets: string[];
  sites: string[];
  secretsFiles: string[];
  envFiles: string[];
  /** Each flag forge cf deploy sets or refuses itself, as typed. */
  owned: { name: string; typed: string }[];
}

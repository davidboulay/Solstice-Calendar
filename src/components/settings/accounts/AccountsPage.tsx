import { EngineAccounts } from "./EngineAccounts"

/** The Accounts tab: connected accounts (Google/Microsoft/iCloud/local).
 * Provider-specific feature toggles live in each account's Options fold-out. */
export function AccountsPage() {
  return <EngineAccounts />
}

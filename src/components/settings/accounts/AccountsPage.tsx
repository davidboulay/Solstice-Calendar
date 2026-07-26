import { GoogleFeaturesPage } from "@/components/settings/google/GoogleFeaturesPage"

import { EngineAccounts } from "./EngineAccounts"

/** The Accounts tab: connected accounts (Google/Microsoft/iCloud/local),
 * plus the Google feature toggles that ride the Google account's consent. */
export function AccountsPage() {
  return (
    <div className="flex flex-col gap-8">
      <EngineAccounts />
      <GoogleFeaturesPage />
    </div>
  )
}

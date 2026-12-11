// Backward-compatible barrel — implementations moved to `web/src/features/settings/`
export {
  MemorySettingsSection,
  AgentsSettingsSection,
  UsageHistorySection,
  UpdateCheckCard,
  TerminalSettingsCard,
  DoctorDiagnosticsCard,
  GeneralPreferencesCard,
  applyGeneralPrefsToDom,
  playSoftNotificationTone,
  type GeneralPrefsConfig,
} from "../features/settings";

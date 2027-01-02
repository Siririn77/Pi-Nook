import React, { useEffect, useState } from "react";
import { IconCheck, IconRefresh, IconShieldLock } from "@tabler/icons-react";
import type { BrowserSettings, ProviderTestResult, PublicSearchConfig } from "../types";
import { HarnessSelect } from "./HarnessSelect";
import { isComposingEvent } from "../lib/keyboard";

function maskStatus(provider: { configured: boolean; source: string; keyMasked: string; needsKey: boolean; id: string }): string {
  if (provider.id === "duckduckgo") return "Keyless fallback";
  if (!provider.configured) return "Not configured";
  if (!provider.needsKey) return "Configured";
  return provider.keyMasked || (provider.source === "env" ? "From environment" : "Configured");
}

export function BrowserSettingsSection() {
  const [config, setConfig] = useState<PublicSearchConfig | null>(null);
  const [browserSettings, setBrowserSettings] = useState<BrowserSettings | null>(null);
  const [keyInputs, setKeyInputs] = useState<Record<string, string>>({});
  const [baseInputs, setBaseInputs] = useState<Record<string, string>>({});
  const [testing, setTesting] = useState<Record<string, boolean>>({});
  const [testResults, setTestResults] = useState<Record<string, ProviderTestResult>>({});
  const [savingProvider, setSavingProvider] = useState<string | null>(null);
  const [savedProvider, setSavedProvider] = useState<string | null>(null);
  const [homepage, setHomepage] = useState("");
  const [profile, setProfile] = useState("default");
  const [proxy, setProxy] = useState("");
  const [locale, setLocale] = useState("en-US");
  const [timezone, setTimezone] = useState("");
  const [searchProvider, setSearchProvider] = useState("auto");
  const [stealth, setStealth] = useState(true);
  const [downloads, setDownloads] = useState(false);
  const [browserSaved, setBrowserSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadConfig = async () => {
    try {
      const [nextSearch, nextBrowser] = await Promise.all([
        window.piDesktop.search.getConfig() as Promise<PublicSearchConfig>,
        window.piDesktop.browser.getSettings() as Promise<BrowserSettings>,
      ]);
      setConfig(nextSearch);
      if (nextBrowser) {
        setBrowserSettings(nextBrowser);
        setHomepage(nextBrowser.homepage || "");
        setProfile(nextBrowser.profile || "default");
        setProxy(nextBrowser.proxy || "");
        setLocale(nextBrowser.locale || "en-US");
        setTimezone(nextBrowser.timezone || "");
        setSearchProvider(nextBrowser.searchProvider || "auto");
        setStealth(Boolean(nextBrowser.stealth));
        setDownloads(Boolean(nextBrowser.downloads));
      }
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : String(loadError));
    }
  };

  useEffect(() => {
    void loadConfig();
  }, []);

  const patchSearchConfig = async (patch: Record<string, unknown>) => {
    try {
      setError(null);
      const next = (await window.piDesktop.search.setConfig(patch)) as PublicSearchConfig;
      setConfig(next);
      return next;
    } catch (patchError) {
      setError(patchError instanceof Error ? patchError.message : String(patchError));
      return null;
    }
  };

  const saveProvider = async (id: string) => {
    setSavingProvider(id);
    try {
      const next = await patchSearchConfig(
        id === "searxng"
          ? { providers: { searxng: { baseUrl: baseInputs.searxng ?? config?.providers.find((p) => p.id === "searxng")?.baseUrl ?? "" } } }
          : { providers: { [id]: { apiKey: keyInputs[id] || "" } } },
      );
      if (next) {
        setKeyInputs((prev) => ({ ...prev, [id]: "" }));
        if (id === "searxng") {
          setBaseInputs((prev) => ({ ...prev, searxng: next.providers.find((p) => p.id === "searxng")?.baseUrl || "" }));
        }
        setSavedProvider(id);
        window.setTimeout(() => setSavedProvider((current) => (current === id ? null : current)), 1800);
      }
    } finally {
      setSavingProvider(null);
    }
  };

  const clearProvider = async (id: string) => {
    const next = await patchSearchConfig(
      id === "searxng" ? { providers: { searxng: { baseUrl: "" } } } : { providers: { [id]: { clearKey: true } } },
    );
    if (next && id === "searxng") setBaseInputs((prev) => ({ ...prev, searxng: "" }));
  };

  const testProvider = async (id: string) => {
    setTesting((prev) => ({ ...prev, [id]: true }));
    try {
      const result = (await window.piDesktop.search.testProvider({ provider: id })) as ProviderTestResult;
      setTestResults((prev) => ({ ...prev, [id]: result }));
    } catch (testError) {
      setTestResults((prev) => ({
        ...prev,
        [id]: {
          ok: false,
          provider: id,
          ms: 0,
          count: 0,
          error: testError instanceof Error ? testError.message : String(testError),
        },
      }));
    } finally {
      setTesting((prev) => ({ ...prev, [id]: false }));
    }
  };

  const saveBrowser = async () => {
    try {
      setError(null);
      const next = (await window.piDesktop.browser.setSettings({
        homepage,
        profile,
        proxy,
        locale,
        timezone,
        searchProvider,
        stealth,
        downloads,
      })) as BrowserSettings;
      setBrowserSettings(next);
      setBrowserSaved(true);
      window.setTimeout(() => setBrowserSaved(false), 1800);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : String(saveError));
    }
  };

  const setHostedOptIn = async (next: boolean) => {
    await patchSearchConfig({ scrape: { hostedOptIn: next } });
  };

  return (
    <>
      <section className="settings-section browser-settings-section" data-settings-section="search" tabIndex={-1}>
        <div className="settings-section-title">Search &amp; Browser</div>
        <div className="settings-row">
          <div>
            <div className="settings-label">Default search engine</div>
            <div className="settings-desc">Used by Nocturne Search in the browser panel. Auto walks the provider chain below.</div>
          </div>
          <HarnessSelect
            className="text-input browser-settings-select"
            value={searchProvider}
            ariaLabel="Default search provider"
            onChange={setSearchProvider}
            options={[
              { value: "auto", label: "Auto (provider chain)" },
              ...(config?.providers || []).map((provider) => ({ value: provider.id, label: provider.label })),
            ]}
          />
        </div>

        <div className="browser-settings-subhead">
          <span>Search providers</span>
          {config?.parseError && <span className="browser-settings-error">{config.parseError}</span>}
        </div>
        <div className="browser-provider-list">
          {(config?.providers || []).map((provider) => {
            const result = testResults[provider.id];
            return (
              <div key={provider.id} className="browser-provider-row" data-provider={provider.id}>
                <div className="browser-provider-head">
                  <span className="browser-provider-name">{provider.label}</span>
                  <span className={`browser-provider-status ${provider.configured ? "is-configured" : ""}`}>
                    {maskStatus(provider)}
                  </span>
                </div>
                {provider.id === "searxng" ? (
                  <div className="browser-provider-controls">
                    <input
                      className="text-input browser-provider-input"
                      value={baseInputs.searxng ?? provider.baseUrl ?? ""}
                      placeholder="https://searx.example.com"
                      spellCheck={false}
                      aria-label="SearXNG base URL"
                      onChange={(event) => setBaseInputs((prev) => ({ ...prev, searxng: event.target.value }))}
                    />
                    <button
                      type="button"
                      className="btn btn-ghost btn-small"
                      disabled={savingProvider === provider.id}
                      onClick={() => void saveProvider(provider.id)}
                    >
                      {savedProvider === provider.id ? <IconCheck size={13} /> : null}
                      {savingProvider === provider.id ? "Saving…" : "Save"}
                    </button>
                    {provider.source === "config" && (
                      <button type="button" className="btn btn-ghost btn-small" onClick={() => void clearProvider(provider.id)}>
                        Clear
                      </button>
                    )}
                  </div>
                ) : provider.needsKey ? (
                  <div className="browser-provider-controls">
                    <input
                      className="text-input browser-provider-input"
                      type="password"
                      value={keyInputs[provider.id] || ""}
                      placeholder={provider.configured ? `Replace key (${provider.keyMasked})` : "Paste API key…"}
                      autoComplete="off"
                      spellCheck={false}
                      aria-label={`${provider.label} API key`}
                      onChange={(event) => setKeyInputs((prev) => ({ ...prev, [provider.id]: event.target.value }))}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" && !isComposingEvent(event) && keyInputs[provider.id]) void saveProvider(provider.id);
                      }}
                    />
                    <button
                      type="button"
                      className="btn btn-ghost btn-small"
                      disabled={!keyInputs[provider.id] || savingProvider === provider.id}
                      onClick={() => void saveProvider(provider.id)}
                    >
                      {savedProvider === provider.id ? <IconCheck size={13} /> : null}
                      {savingProvider === provider.id ? "Saving…" : "Save"}
                    </button>
                    {provider.source === "config" && (
                      <button type="button" className="btn btn-ghost btn-small" onClick={() => void clearProvider(provider.id)}>
                        Clear
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="browser-provider-controls">
                    <span className="browser-provider-note">No API key needed.</span>
                  </div>
                )}
                <div className="browser-provider-foot">
                  <button
                    type="button"
                    className="btn btn-ghost btn-small"
                    disabled={!provider.configured || testing[provider.id]}
                    onClick={() => void testProvider(provider.id)}
                    title="Run a small test query against this provider"
                  >
                    <IconRefresh size={12} /> {testing[provider.id] ? "Testing…" : "Test"}
                  </button>
                  {result && (
                    <span className={`browser-provider-test ${result.ok ? "is-ok" : "is-error"}`}>
                      {result.ok ? `${result.count} result${result.count === 1 ? "" : "s"} · ${result.ms}ms` : result.error || "Failed"}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        <div className="settings-row">
          <div>
            <div className="settings-label">Hosted page scraping</div>
            <div className="settings-desc">
              Off by default. When enabled, explicit hosted extraction (Jina Reader / Firecrawl) may be used; local scraping still applies SSRF protection and size limits.
            </div>
          </div>
          <button
            type="button"
            className={`toggle ${config?.scrape.hostedOptIn ? "is-on" : ""}`}
            aria-pressed={Boolean(config?.scrape.hostedOptIn)}
            onClick={() => void setHostedOptIn(!config?.scrape.hostedOptIn)}
          >
            <span />
          </button>
        </div>
        {config?.configPath && <div className="settings-desc browser-settings-path">Config: {config.configPath} (0600, keys never leave the main process)</div>}

        <div className="browser-settings-grid" data-settings-section="browser" tabIndex={-1}>
          <label className="browser-settings-field">
            <span>Homepage</span>
            <input
              className="text-input"
              value={homepage}
              placeholder="https://… (optional)"
              spellCheck={false}
              onChange={(event) => setHomepage(event.target.value)}
            />
          </label>
          <label className="browser-settings-field">
            <span>Profile</span>
            <input
              className="text-input"
              value={profile}
              placeholder="default"
              spellCheck={false}
              onChange={(event) => setProfile(event.target.value)}
            />
          </label>
          <label className="browser-settings-field browser-settings-wide">
            <span>Proxy (optional)</span>
            <input
              className="text-input"
              value={proxy}
              placeholder="http://host:port or socks5://host:port"
              spellCheck={false}
              onChange={(event) => setProxy(event.target.value)}
            />
          </label>
          <label className="browser-settings-field">
            <span>Locale</span>
            <input
              className="text-input"
              value={locale}
              placeholder="en-US"
              spellCheck={false}
              onChange={(event) => setLocale(event.target.value)}
            />
          </label>
          <label className="browser-settings-field">
            <span>Timezone</span>
            <input
              className="text-input"
              value={timezone}
              placeholder="e.g. Europe/Berlin"
              spellCheck={false}
              onChange={(event) => setTimezone(event.target.value)}
            />
          </label>
        </div>
        <div className="settings-row">
          <div>
            <div className="settings-label">Stealth profile</div>
            <div className="settings-desc">
              Realistic Chrome UA, minimal automation-signal patches and WebRTC non-proxied UDP disabled. This is privacy hygiene, not a promise to defeat anti-bot systems or CAPTCHAs.
            </div>
          </div>
          <button
            type="button"
            className={`toggle ${stealth ? "is-on" : ""}`}
            aria-pressed={stealth}
            onClick={() => setStealth((value) => !value)}
          >
            <span />
          </button>
        </div>
        <div className="settings-row">
          <div>
            <div className="settings-label">Allow downloads</div>
            <div className="settings-desc">Off by default — the browser denies downloads unless explicitly enabled here.</div>
          </div>
          <button
            type="button"
            className={`toggle ${downloads ? "is-on" : ""}`}
            aria-pressed={downloads}
            onClick={() => setDownloads((value) => !value)}
          >
            <span />
          </button>
        </div>
        <div className="browser-settings-actions">
          <button type="button" className="btn btn-primary btn-small" onClick={() => void saveBrowser()}>
            {browserSaved ? <IconCheck size={13} /> : <IconShieldLock size={13} />}
            {browserSaved ? "Saved" : "Save browser settings"}
          </button>
          {browserSettings && <span className="browser-settings-note">New tabs pick up profile/proxy changes; stealth/zoom/locale apply to existing tabs where possible.</span>}
        </div>
        {error && <div className="browser-settings-error">{error}</div>}
      </section>
    </>
  );
}

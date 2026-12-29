import type { Plugin } from '@opencode-ai/plugin';
import type { Plugin as V2PluginModule } from '@opencode/plugin';

type WebsearchCitedPluginSet = { plugin: Plugin; googlePlugin: Plugin; openPlugin: Plugin };

declare const WebsearchCitedPlugin: Plugin;

declare const WebsearchCitedGooglePlugin: Plugin;
declare const WebsearchCitedOpenAIPlugin: Plugin;

declare function createWebsearchCitedPlugins(): WebsearchCitedPluginSet;

export { WebsearchCitedPlugin, WebsearchCitedGooglePlugin, WebsearchCitedOpenAIPlugin, createWebsearchCitedPlugins };
export type { WebsearchCitedPluginSet };
export default V2PluginModule.Plugin & { server: Plugin };

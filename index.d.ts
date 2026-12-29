import type { Plugin } from '@opencode-ai/plugin';
import type { Plugin as V2PluginModule } from '@opencode/plugin';

declare const WebsearchCitedPlugin: Plugin;

declare const WebsearchCitedGooglePlugin: Plugin;
declare const WebsearchCitedOpenAIPlugin: Plugin;

export { WebsearchCitedGooglePlugin, WebsearchCitedOpenAIPlugin };
export default V2PluginModule.Plugin & { server: Plugin };

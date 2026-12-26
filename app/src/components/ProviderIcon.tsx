import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { SvgXml } from 'react-native-svg';
import { PROVIDER_ICON_ASSETS } from './providerIconAssets.ts';

export type ProviderIconAsset = keyof typeof PROVIDER_ICON_ASSETS;

interface ProviderIconProps {
  provider: string;
  displayName?: string;
  modelId?: string;
  modelName?: string;
  size?: number;
}

const BRAND_COLORS: Record<string, string> = {
  deepseek: '#4D6BFE', deepinfra: '#6374FF', openai: '#111827', anthropic: '#D97745',
  qwen: '#315EFB', fireworks: '#F04D35', relace: '#18212F', google: '#4285F4',
  googlecloud: '#4285F4', cloudflare: '#F38020', typesafe: '#D52B91', cohere: '#39594D',
  nvidia: '#76B900', zai: '#17191C', xiaomi: '#FF6900', wafer: '#161616', voyage: '#012E33',
  venice: '#E05A2D', upstage: '#805DFA', minimax: '#E2167E', mistral: '#F06428',
  groq: '#111111', grok: '#111111', meta: '#087EDE', chatglm: '#356AE6', kimi: '#1783FF',
  moonshot: '#7357D9', aws: '#232F3E', azure: '#0078D4',
};

const ASSET_BY_BRAND: Record<string, ProviderIconAsset> = {
  deepseek: 'deepseek-color', deepinfra: 'deepinfra', openai: 'openai', anthropic: 'anthropic',
  qwen: 'qwen-color', fireworks: 'fireworks', relace: 'relace', google: 'google-color',
  googlecloud: 'googlecloud', cloudflare: 'cloudflare-color', typesafe: 'typesafeai',
  cohere: 'cohere-color', nvidia: 'nvidia-color', zai: 'zai', xiaomi: 'xiaomimimo',
  wafer: 'wafer', voyage: 'voyage-color', venice: 'venice-color', upstage: 'upstage-color',
  minimax: 'minimax-color', mistral: 'mistral-color', groq: 'groq', grok: 'grok', meta: 'meta-color',
  chatglm: 'chatglm-color', kimi: 'kimi-color', moonshot: 'moonshot', aws: 'aws-color', azure: 'azure-color',
};

function normalize(value: string | undefined): string {
  return (value || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function contains(value: string, terms: string[]): boolean {
  return terms.some(term => value.includes(normalize(term)));
}

/** Resolve a known brand from live provider data and model metadata. */
export function resolveProviderBrand(
  provider: string,
  displayName?: string,
  modelId?: string,
  modelName?: string,
): string | undefined {
  const providerValue = `${normalize(provider)} ${normalize(displayName)}`.trim();
  const modelValue = `${normalize(modelId)} ${normalize(modelName)}`.trim();

  if (providerValue) {
    if (contains(providerValue, ['deepseek'])) return 'deepseek';
    if (contains(providerValue, ['anthropic', 'claude'])) return 'anthropic';
    if (contains(providerValue, ['deepinfra'])) return 'deepinfra';
    if (contains(providerValue, ['openai'])) return 'openai';
    if (contains(providerValue, ['cloudflare'])) return 'cloudflare';
    if (contains(providerValue, ['fireworks'])) return 'fireworks';
    if (contains(providerValue, ['relace'])) return 'relace';
    if (contains(providerValue, ['googlevertex', 'googlecloud', 'vertex'])) return 'googlecloud';
    if (contains(providerValue, ['typesafe'])) return 'typesafe';
    if (contains(providerValue, ['cohere'])) return 'cohere';
    if (contains(providerValue, ['nvidia'])) return 'nvidia';
    if (contains(providerValue, ['upstage'])) return 'upstage';
    if (contains(providerValue, ['xiaomi', 'mimo'])) return 'xiaomi';
    if (contains(providerValue, ['zai'])) return 'zai';
    if (contains(providerValue, ['wafer'])) return 'wafer';
    if (contains(providerValue, ['voyage'])) return 'voyage';
    if (contains(providerValue, ['venice'])) return 'venice';
  }

  if (!modelValue) return undefined;
  if (contains(modelValue, ['deepseek'])) return 'deepseek';
  if (contains(modelValue, ['claude', 'anthropic'])) return 'anthropic';
  if (contains(modelValue, ['gpt', 'chatgpt', 'codex', 'openai'])) return 'openai';
  if (contains(modelValue, ['gemini', 'gemma', 'vertex', 'google'])) return 'google';
  if (contains(modelValue, ['qwen', 'tongyi'])) return 'qwen';
  if (contains(modelValue, ['moonshot'])) return 'moonshot';
  if (contains(modelValue, ['kimi'])) return 'kimi';
  if (contains(modelValue, ['mimo', 'xiaomi'])) return 'xiaomi';
  if (contains(modelValue, ['minimax'])) return 'minimax';
  if (contains(modelValue, ['mistral'])) return 'mistral';
  if (contains(modelValue, ['grok', 'xai'])) return 'grok';
  if (contains(modelValue, ['llama', 'meta'])) return 'meta';
  if (contains(modelValue, ['glm', 'zhipu', 'chatglm'])) return 'chatglm';
  if (contains(modelValue, ['groq'])) return 'groq';
  return undefined;
}

export function getProviderInitial(provider: string, displayName?: string, modelName?: string): string {
  const label = (modelName || displayName || provider || '?').trim();
  const compact = label.replace(/[^\p{L}\p{N}]/gu, '');
  return Array.from(compact || '?')[0].toUpperCase();
}

const COLORED_SVG_CACHE = new Map<string, string>();

function getColoredSvgXml(asset: ProviderIconAsset, brand: string): string {
  const key = `${asset}:${brand}`;
  let cached = COLORED_SVG_CACHE.get(key);
  if (!cached) {
    cached = PROVIDER_ICON_ASSETS[asset].replaceAll('currentColor', BRAND_COLORS[brand] || '#5A6472');
    COLORED_SVG_CACHE.set(key, cached);
  }
  return cached;
}

export const ProviderIcon = React.memo(function ProviderIcon({
  provider, displayName, modelId, modelName, size = 34,
}: ProviderIconProps) {
  const brand = useMemo(
    () => resolveProviderBrand(provider, displayName, modelId, modelName),
    [displayName, modelId, modelName, provider],
  );
  const asset = brand ? ASSET_BY_BRAND[brand] : undefined;
  const xml = asset && brand ? getColoredSvgXml(asset, brand) : undefined;
  const initial = getProviderInitial(provider, displayName, modelName);
  const labelName = (modelName || displayName || provider || '模型').trim();

  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={`${labelName} 图标`}
      style={[styles.icon, { width: size, height: size, borderRadius: Math.round(size * 0.27) }]}
    >
      {xml ? (
        <SvgXml xml={xml} width={size * 0.68} height={size * 0.68} />
      ) : (
        <Text style={[styles.initial, { fontSize: Math.max(11, Math.round(size * 0.46)) }]}>
          {initial}
        </Text>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  icon: { alignItems: 'center', justifyContent: 'center', backgroundColor: '#F1F3F6', flexShrink: 0 },
  initial: { color: '#485260', fontWeight: '800', letterSpacing: -0.4 },
});

import defaultMdxComponents from 'fumadocs-ui/mdx';
import { Downloads } from '@/components/download';
import { Keys, KeysNote } from '@/components/keys';
import type { MDXComponents } from 'mdx/types';

export function getMDXComponents(components?: MDXComponents) {
  return {
    ...defaultMdxComponents,
    Downloads,
    Keys,
    KeysNote,
    ...components,
  } satisfies MDXComponents;
}

export const useMDXComponents = getMDXComponents;

declare global {
  type MDXProvidedComponents = ReturnType<typeof getMDXComponents>;
}

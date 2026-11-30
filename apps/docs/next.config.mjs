import { createMDX } from 'fumadocs-mdx/next';

const withMDX = createMDX();

/** @type {import('next').NextConfig} */
const config = {
  output: 'export',
  reactStrictMode: true,
  // The repository's own AGENTS.md covers this project.
  agentRules: false,
};

export default withMDX(config);

import adapter from '@sveltejs/adapter-auto';
import { sveltekit } from '@sveltejs/kit/vite';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';

export default defineConfig({
	plugins: [sveltekit({ adapter: adapter(), preprocess: vitePreprocess() })],
	  optimizeDeps: {
		exclude: ['@project516/ffmpeg-wasm', '@project516/ffmpeg-wasm-util']
	  },
	  server: {
		fs: {
			allow: ['../..']
		}
	  }	
});

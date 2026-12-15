import { mount } from 'svelte';
import { registerSW } from 'virtual:pwa-register';
import App from './App.svelte';
import './app.css';

const target = document.getElementById('app');
if (!target) throw new Error('#app element missing');

const app = mount(App, { target });

// Precache the app shell so it loads offline from the second visit on.
if ('serviceWorker' in navigator) {
  registerSW({ immediate: true });
}

export default app;

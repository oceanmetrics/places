import { reloadOnStaleChunks } from '@oceanmetrics/nav/fresh'
import { mount } from 'svelte'
import './app.css'
import App from './App.svelte'

// a page left open over a deploy reloads once into the new build when a chunk of its old one is gone
reloadOnStaleChunks()
mount(App, { target: document.getElementById('app')! })

import '@fontsource-variable/outfit';
import './style.css';
import { App } from './core/app';
import { FIDGETS } from './fidgets';

new App(document.getElementById('stage') as HTMLCanvasElement, document.getElementById('hud')!, FIDGETS);

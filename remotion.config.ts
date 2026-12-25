import {Config} from '@remotion/cli/config';

// Lightweight defaults for a 16 GB RAM / integrated-graphics laptop.
Config.setVideoImageFormat('jpeg');
Config.setOverwriteOutput(true);
Config.setConcurrency(2);

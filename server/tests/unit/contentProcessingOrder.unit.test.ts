import { describe, expect, test } from '@jest/globals';
import { getProcessingOrder } from '../../src/content/path-utils.js';

const SCENE = '/content/scenes/cafe/scene_cafe.yaml';
const UNTYPED = '/content/lore/media/platform_posts.yaml';
const CHARACTER = '/content/characters/ana/char_ana.yaml';

describe('getProcessingOrder', () => {
  test.each([
    [[SCENE, UNTYPED, CHARACTER]],
    [[UNTYPED, SCENE, CHARACTER]],
    [[SCENE, CHARACTER, UNTYPED]],
  ])('puts characters before scenes, and files without a content type last: %j', (files) => {
    expect(getProcessingOrder([...files])).toEqual([CHARACTER, SCENE, UNTYPED]);
  });
});

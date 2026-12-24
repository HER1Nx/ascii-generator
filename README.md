# ASCII generator

Turns photos, block structures and seed generated scenes into ASCII drawings. 

Open `index.html`

- **Photo:** open, drop or paste an image, then crop and adjust it.
- **Blocks:** click on the object to add or cut blocks.
- **Scene:** fire, water, sky or glow. The same seed always gives the same drawing.

## Saved objects

An object is a list of steps, `[kind, x, y, z, width, depth, height]`, inside a cube of 14 blocks. `x` and `y` are on the floor and `z` points up:

```json
[["add", 3, 3, 0, 8, 8, 5], ["cut", 7, 7, 3, 4, 4, 2], ["accent", 4, 4, 5, 3, 3, 3]]
```

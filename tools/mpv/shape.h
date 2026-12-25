#pragma once

struct ao;
struct shape;

struct shape *shape_create(void *parent);
// Any thread. `bands` is "preamp;PK,frequency,gain,q;LS,...;HS,..." with decibels and hertz, or NULL.
void shape_set(struct shape *s, const char *bands, double volume);
// How many samples were too loud for the output so far.
int shape_clipped(struct shape *s);
// The audio thread only.
void shape_run(struct shape *s, struct ao *ao, void **data, int frames);

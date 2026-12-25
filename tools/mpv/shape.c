/*
 * Tonearm's sound step for mpv: volume, a parametric equalizer and dither, as the very last thing
 * before the output. Songs are joined by then, so the filters run on across a gapless join.
 * Every change is blended in, so none can be heard as a click. With the volume at full and no
 * equalizer the samples are not touched at all.
 *
 * Copyright (c) 2026 Dima Belitsky
 *
 * This file is free software; you can redistribute it and/or
 * modify it under the terms of the GNU Lesser General Public
 * License as published by the Free Software Foundation; either
 * version 2.1 of the License, or (at your option) any later version.
 */

#include <math.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include "audio/format.h"
#include "internal.h"
#include "osdep/threads.h"
#include "shape.h"
#include "ta/ta_talloc.h"

#define BANDS 32
#define BLEND 0.03 // seconds

struct band {
    char type; // P: peak, L: low shelf, H: high shelf
    double frequency, gain, q;
};

// What the samples go through. Bands past the last one let everything pass.
struct curve {
    int bands;
    double gain;
    double c[BANDS][5]; // b0 b1 b2 a1 a2
};

struct shape {
    mp_mutex lock; // for what is wanted
    int version, bands;
    double gain;
    struct band band[BANDS];

    // The audio thread's own.
    int seen, left, all; // samples until the change is complete, and what it takes in all
    bool started;
    struct curve now, from, goal;
    double state[MP_NUM_CHANNELS][BANDS][2];
    uint64_t seed;

    atomic_int clipped;
};

static void shape_destroy(void *p)
{
    struct shape *s = p;
    mp_mutex_destroy(&s->lock);
}

struct shape *shape_create(void *parent)
{
    struct shape *s = talloc_zero(parent, struct shape);
    mp_mutex_init(&s->lock);
    talloc_set_destructor(s, shape_destroy);
    s->gain = s->now.gain = 1;
    s->seed = 0x9E3779B97F4A7C15;
    return s;
}

void shape_set(struct shape *s, const char *bands, double volume)
{
    struct band band[BANDS];
    int n = 0, used = 0;
    double preamp = 0;
    if (bands && sscanf(bands, "%lf%n", &preamp, &used) == 1) {
        bands += used;
        struct band b;
        char kind;
        while (n < BANDS && sscanf(bands, ";%c%c,%lf,%lf,%lf%n", &b.type, &kind, &b.frequency, &b.gain, &b.q, &used) == 5) {
            bands += used;
            if (strchr("PLH", b.type) && b.frequency > 0 && b.q > 0 && isfinite(b.frequency + b.gain + b.q))
                band[n++] = b;
        }
    }
    double gain = volume * pow(10, preamp / 20);
    mp_mutex_lock(&s->lock);
    // mpv says the same again whenever a song begins; that must not touch a sample.
    bool same = s->gain == gain && s->bands == n;
    for (int b = 0; b < n; b++) {
        struct band *o = &s->band[b], *w = &band[b];
        same = same && o->type == w->type && o->frequency == w->frequency && o->gain == w->gain && o->q == w->q;
        *o = *w;
    }
    s->gain = gain;
    s->bands = n;
    s->version += !same;
    mp_mutex_unlock(&s->lock);
}

int shape_clipped(struct shape *s)
{
    return atomic_load(&s->clipped);
}

// The filters of Robert Bristow-Johnson's cookbook, which AutoEq and Equalizer APO use as well.
static void filter(const struct band *in, double rate, double *c)
{
    double a = pow(10, in->gain / 40), w = 2 * M_PI * MPMIN(in->frequency, rate * 0.49) / rate;
    double cs = cos(w), al = sin(w) / (2 * in->q), b0, b1, b2, a0, a1, a2;
    if (in->type == 'P') {
        b0 = 1 + al * a, b1 = -2 * cs, b2 = 1 - al * a;
        a0 = 1 + al / a, a1 = -2 * cs, a2 = 1 - al / a;
    } else {
        double t = in->type == 'L' ? 1 : -1, k = 2 * sqrt(a) * al;
        b0 = a * ((a + 1) - t * (a - 1) * cs + k);
        b1 = t * 2 * a * ((a - 1) - t * (a + 1) * cs);
        b2 = a * ((a + 1) - t * (a - 1) * cs - k);
        a0 = (a + 1) + t * (a - 1) * cs + k;
        a1 = -t * 2 * ((a - 1) + t * (a + 1) * cs);
        a2 = (a + 1) + t * (a - 1) * cs - k;
    }
    c[0] = b0 / a0, c[1] = b1 / a0, c[2] = b2 / a0, c[3] = a1 / a0, c[4] = a2 / a0;
}

// Takes over what is wanted. Between two stable filters every blend is stable too.
static void look(struct shape *s, double rate)
{
    if (mp_mutex_trylock(&s->lock))
        return; // being written right now: next time
    if (s->seen != s->version) {
        s->seen = s->version;
        struct curve *g = &s->goal;
        *g = (struct curve){ .bands = s->bands, .gain = s->gain };
        for (int b = 0; b < BANDS; b++)
            g->c[b][0] = 1;
        for (int b = 0; b < s->bands; b++)
            filter(&s->band[b], rate, g->c[b]);
        for (int b = s->now.bands; b < BANDS; b++)
            memcpy(s->now.c[b], (double[5]){1}, sizeof(s->now.c[b]));
        s->left = s->all = s->started ? MPMAX(1, (int)(rate * BLEND)) : 0;
        if (s->left) {
            s->from = s->now;
            s->now.bands = MPMAX(s->now.bands, g->bands);
        } else {
            s->now = *g;
        }
    }
    mp_mutex_unlock(&s->lock);
}

static double uniform(struct shape *s)
{
    s->seed ^= s->seed << 13;
    s->seed ^= s->seed >> 7;
    s->seed ^= s->seed << 17;
    return (s->seed >> 11) * 0x1p-53;
}

// To whole steps of the output. Triangular dither turns the rounding error into even, very quiet
// noise; true silence stays silent.
static double steps(struct shape *s, double v, double most)
{
    if (fabs(v) < 1e-9)
        return 0;
    if (v > most + 0.5 || v < -most - 1.5)
        atomic_fetch_add(&s->clipped, 1);
    v = rint(v + uniform(s) - uniform(s));
    return MPCLAMP(v, -most - 1, most);
}

static double limit(struct shape *s, double v)
{
    if (fabs(v) <= 1)
        return v;
    atomic_fetch_add(&s->clipped, 1);
    return v > 0 ? 1 : -1;
}

static bool untouched(const struct curve *w)
{
    return !w->bands && w->gain == 1;
}

void shape_run(struct shape *s, struct ao *ao, void **data, int frames)
{
    int format = af_fmt_from_planar(ao->format), channels = MPMIN(ao->channels.num, MP_NUM_CHANNELS);
    if (frames <= 0 || (format != AF_FORMAT_S16 && format != AF_FORMAT_S32 && format != AF_FORMAT_FLOAT && format != AF_FORMAT_DOUBLE))
        return;
    look(s, ao->samplerate);
    s->started = true;
    if (!s->left && untouched(&s->now))
        return;

    bool planar = af_fmt_is_planar(ao->format);
    int stride = planar ? 1 : ao->channels.num;
    for (int i = 0; i < frames; i++) {
        struct curve *w = &s->now;
        if (s->left) {
            // Slow at both ends, so the change itself has no corners.
            double t = 1 - (double)--s->left / s->all, e = t * t * (3 - 2 * t);
            w->gain = s->from.gain + e * (s->goal.gain - s->from.gain);
            for (int b = 0; b < w->bands; b++) {
                for (int k = 0; k < 5; k++)
                    w->c[b][k] = s->from.c[b][k] + e * (s->goal.c[b][k] - s->from.c[b][k]);
            }
            if (!s->left) {
                *w = s->goal;
                for (int c = 0; c < channels; c++)
                    memset(s->state[c][w->bands], 0, (BANDS - w->bands) * sizeof(s->state[c][0]));
            }
        }
        if (!s->left && untouched(w))
            return; // the rest of this block passes as it is
        for (int c = 0; c < channels; c++) {
            void *plane = data[planar ? c : 0];
            int at = i * stride + (planar ? 0 : c);
            double v = 0;
            switch (format) {
            case AF_FORMAT_S16:    v = ((int16_t *)plane)[at]; break;
            case AF_FORMAT_S32:    v = ((int32_t *)plane)[at] / 256.0; break; // no DAC resolves more than 24 bits
            case AF_FORMAT_FLOAT:  v = ((float *)plane)[at]; break;
            case AF_FORMAT_DOUBLE: v = ((double *)plane)[at]; break;
            }
            v = isfinite(v) ? v * w->gain : 0; // a broken sample must not stay in the filters
            for (int b = 0; b < w->bands; b++) {
                double *k = w->c[b], *z = s->state[c][b], o = k[0] * v + z[0];
                z[0] = k[1] * v - k[3] * o + z[1];
                z[1] = k[2] * v - k[4] * o;
                v = o;
            }
            switch (format) {
            case AF_FORMAT_S16:    ((int16_t *)plane)[at] = steps(s, v, INT16_MAX); break;
            case AF_FORMAT_S32:    ((int32_t *)plane)[at] = (int32_t)steps(s, v, 8388607) * 256; break;
            case AF_FORMAT_FLOAT:  ((float *)plane)[at] = limit(s, v); break;
            case AF_FORMAT_DOUBLE: ((double *)plane)[at] = limit(s, v); break;
            }
        }
    }
    // What is left ringing in silence would only slow the processor down.
    for (int c = 0; c < channels; c++) {
        for (int b = 0; b < s->now.bands; b++) {
            for (int k = 0; k < 2; k++) {
                if (fabs(s->state[c][b][k]) < 1e-30)
                    s->state[c][b][k] = 0;
            }
        }
    }
}

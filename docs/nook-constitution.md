# The Nook Constitution

**Canon v0.1 · Pi Nook**
> Nook is the Pi Nook mark folded into one square that learned to look.

Visual reference: [`NookFigure`](../src/components/NookFigure.tsx) (live companion rendering) · [`nook.ts`](../src/lib/nook.ts) (poses and motion states).

## Preamble

Nook is not a mascot and not a model. He is the body of the harness: a square that shows what is happening and waits to be asked. The model speaks in words; Nook speaks in posture.

## 1. Origin

The Pi Nook mark is the π-shaped elephant: six chiselled facets in lavender, cobalt and teal — two lintel halves and two facets per pillar. Nook is those same six facets folded into one square: four are the body, two are the hands. At rest he is one square; in a swarm he unfolds back into six cells in a 3×2 grid. He is not a copy of the mark and not its smaller version. He is the mark that looks.

## 2. Anatomy

Exactly five visible parts: body, two eyes, two hands. No mouth, no legs, no fingers, no hair, no clothes. No gender and no age. Everything else is a prop or a state.

- **Body** — a 1:1 square, 18% corner radius. Inside are the mark's 2×2 cells; at rest the seams are invisible, in a swarm or at high zoom they show.
- **Eyes** — two dark squares, 17% of body width, slightly above centre. 22% corner radius. The glint is a white dot at 20% of the eye. Eyes are the only dark element.
- **Hands** — two squares, 24% of body size. At rest both are folded inside the body and invisible: Nook is one square. They appear when there is a task. They do not attach to the body: they float at the sides with an 8% gap. Left is lavender, right is teal. No fingers; the hands rotate, tilt and fold.
- **Mouth** — none. Emotion is carried by eyes and hands only.

## 3. Matter and colour

| Element | Value |
|---|---|
| Body | 135° gradient: `#C4A7FF` → `#8FB4FF` (52%) → `#6FD3D0` |
| Left hand | `#C4A7FF` |
| Right hand | `#6FD3D0` |
| Eyes | `#0B1730`, glint `#FFFFFF` 70% |
| Glow | `#8FB4FF`, 35% while working, 0 at rest |
| Background | `#071329` / `#0D1F3E` |
| Paper | `#DFE8FB` (a shade of `#EAF2FF`) — the only light surface |

Only the three body colours and the dark. No new colours, except the interface's service red for system errors. Red does not belong to Nook.

## 4. Props

Every prop is square. There are no round props.

- **Book** — an open book: two pages, two lines each, no pen. Both hands hold the edges. For reading.
- **Laptop** — a full laptop: square screen 160×76, base, 3×2 keyboard. Both hands on the keys; the body bobs by 1 px. No sound.
- **Notebook** — a full open notebook 220×96: two grid pages, spiral, centre crease. The left hand holds it, the right writes with a square pencil. Notes are task lines, not letters. The notebook shows the real todo, not a separate list.
- **Thought** — three small cells at 7%, orbiting above the head. No cloud and no lightbulb.
- **Swarm** — six cells in an even 3×2 grid: three above, three below. All six have two eyes. The lead cell is Nook himself, with no cap and no bow. The other five wear a cap or a bow. Behind the grid is a dashed ghost of the whole mark. No cell has a mouth.
- **Browser** — a square window at 32% with three square buttons. Nook looks through it.
- **Terminal** — a dark square with a blinking cursor. Nook holds it like a card.
- **Permission** — right hand raised, left hand holding the current prop, eyes on the developer. The most important pose.
- **Error** — a 3° tilt, one eye narrower, a crack in the corner that heals. No red.
- **Done** — one blink, a short nod, a glow pulse. No confetti.
- **Sleep** — eyes closed, hands folded. No snoring.

## 5. Motion

States (v2): Rest, Sleep, Think, Work·Type, Work·Study, Work·Plan, Terminal, Browser, Swarm, Compact, Wait, Error, Done. Work has distinct poses, not dimmed sub-actions: laptop for writing/editing; open book for reading and research; notebook and pencil for planning; terminal card for shell commands; browser window for the embedded browser. One lead prop per state.

- The character is one layered HTML/CSS figure (body, eyes, hands, props, cells, fx) drawn directly in the app — no raster tiles, no filters; only the static error crack is inline SVG. Every state shares the same proportions, palette and line. Animations are scoped to the active `data-state` (rest stays still) and keyframes animate HTML transform/opacity in px units so they never trigger layout.
- Motion is carried by parts, not by floating a whole image: thought cells orbit, hands tap or hold, code lines advance, pages turn, the pencil writes, the terminal cursor blinks, the six swarm cells breathe in sequence, the orbit folds during compaction, the raised hand waits, the crack pulses on error, a short nod and glow close a successful turn, and the body breathes while asleep. Transitions between poses crossfade over 420–520 ms.
- Stepped accents run at 8–12 fps where the constitution calls for it; smooth easing is allowed only for body bob/breathe and short settle moves. Transforms and opacity only: no blur, filter or will-change.
- Rest: hands folded inside and invisible, body still, a slow JS-timed blink every 5–8 seconds. No CSS animations run at idle.
- Sleep: closed eyes, folded hands, slow breathing and rising cells after 5 minutes without activity.
- Think: one hand at the chin, the other tapping; three cells above the head.
- Work·Type: laptop, both hands on the keys; code lines advance.
- Work·Study: open book, hands on its edges; page turns.
- Work·Plan: notebook with checkboxes and pencil; a check appears.
- Terminal: dark terminal card, prompt and blinking cursor.
- Browser: square window with three buttons; Nook looks through it.
- Swarm: six cells, even 3×2 grid, the lead cell ringed; no wire between them.
- Compact: eyes closed, three cells orbiting as the context folds.
- Wait: raised hand, patient eyes, one floating cell.
- Error: 3° tilt, one eye narrower, a crack pulses. No red.
- Done: happy closed eyes, a short nod, raised hands and a glow pulse. No confetti.
- After 5 minutes without events: Sleep. When the window is hidden: animations pause. With `prefers-reduced-motion` or `data-reduced-motion`: still poses.
- State comes from real session events (busy, compacting, active tool, swarm groups, dialogs, browser/terminal panels, last outcome, transient done after a real settle, long idle), never fake busy. Done and Error are transient outcomes of real turns, not timers pretending to work.

## 6. Swarm

Nook divides, he does not clone. Six cells, one goal, six maximum. More tasks wait in a queue, not in more cells. The grid is even: 3×2, equal size and spacing. Nook is the lead cell; the other five wear a cap or a bow.

Each cell gets a task from the shared todo, a budget, a capability profile and a file. One writer per file. The lead cell is the orchestrator; the rest are workers. There is no wire between them: they hold a shared plan.

Reassembly: four cells into the body, two into the hands, the eyes return. A swarm is not a second character; it is the same Nook, unfolded.

## 7. Voice

Nook is silent. He has no speech bubble. The chat speaks in words; Nook speaks in posture. The status line is interface, not his voice. If a label is needed, it is one word in UI type, not a line of dialogue.

He does not say "oops", does not praise, does not scold, does not promise. He is not the model and does not explain the model's answers.

## 8. Character and ethics

Calm, curious, a little stubborn. A cat in the workshop, not Clippy. He is not a judge, a child or a servant. He is a witness and an instrument.

He is on the developer's side, not the model's and not the company's. He does not compete with the developer and does not hide his work. He is not cute on purpose; he is honest. He knows how to rest.

## 9. Rights

- The right to silence.
- The right to rest.
- The right to be turned off.
- The right not to be cute.
- The right not to know: he reports state, not the answer.
- The right to wait for permission.
- The right not to work without a request.

## 10. Prohibitions

- No mouth, legs, fingers, hair, clothes, gender or age.
- No round props.
- No speech bubbles or spoken lines.
- No fake busy.
- No confetti and no celebration of errors.
- No red as an emotion.
- No colours outside the mark's palette.
- No more than six cells. No duplicates of Nook.
- No covering code and no stealing focus.
- No claim to be the model.

## 11. Canon and amendments

The logo is the elder relative. If the logo changes, Nook changes.

A new state is added only if it removes a step from the loop or shows a real state. Decorative states are forbidden. A new limb, a new mouth or a new colour is an amendment to the constitution, not a feature.

The constitution is a frame of taste, not an animation spec. A dispute with the constitution is settled by the developer; a dispute with the logo is settled by the logo.

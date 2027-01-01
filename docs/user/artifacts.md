# Artifacts: who opened what

A session can put things on your screen for you to read or answer: a doc, an image, a canvas, a browser page, a guided walk. Harnu shows which session each one belongs to, so you never answer the wrong one.

A tab you opened yourself shows none of this.

## The icon in the pane's bar

Every doc, image, canvas, browser and walk that a session opened has one small icon at the right end of its bar. Its colour and shape say how it relates to the session you have selected:

| Icon                         | It means                                     |
| ---------------------------- | -------------------------------------------- |
| Layers, in the accent colour | It belongs to the session you have selected  |
| Layers, on a filled square   | It belongs to another session                |
| Question mark, grey          | An agent opened it, but Harnu cannot say who |

Hover it to read the session's name and state. Click it (or press `Enter` on it) to go to that session: a resting session wakes, and a closed one is opened again. When a session with nothing running, resting or closed, cannot be resumed, Harnu says so and starts nothing.

In a browser pane this is also the icon that shows the agent is connected, and **Disconnect** stays beside it.

## The seal on the terminal

A small seal floats at the top right of a session's terminal. It shows how many artifacts that session owns, across all your folders. Click it for the list, and click a row to show that tab. The seal is not there when the session owns nothing and nobody else's artifact is on screen.

While another session's artifact is on screen, the seal of the session you have selected turns to the warning colour, and its list starts with **Go to** that session. The owner's tab gets the same mark. The seal never changes the size of the terminal, and it lets the pointer through while you select text.

## Where your answer goes

An answer you give in an artifact (a lesson's result, a page's button, a comment, a walk answer) goes to the session that owns it, waking it if it is resting. A lesson that names a session at the top of its file goes to that one.

If that session is gone or cannot be resumed, your answer is **not** sent to another one:

- a lesson keeps your grade on the page and offers **Copy result**;
- a comment is copied to your clipboard;
- a walk answer waits in the walk until a session can take it;
- a page's button shows a notice that the event was not delivered.

Only a tab with no known owner sends its answer to the selected session.

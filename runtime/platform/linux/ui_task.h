#pragma once
// Runs a function of Cinder's on Phoenix's UI thread, between its other work (ui_task.cpp).

// fn: what the task runs. False: Phoenix's queue isn't known on this build.
bool ui_task_install(void (*fn)());
// From any thread: the function runs on the UI thread soon, once however often this is called before
// it does. False: it won't (Phoenix hasn't queued a task of its own yet, or its tasks look different).
bool ui_task_post();
// UI thread, while Phoenix updates nothing: ends an update of its App with nothing in it. App::notify only
// marks a window as changed; at the end of each update Phoenix has the changed ones ask for a frame. On X11
// a notify does that too, on Wayland it takes this.
void ui_update_end(void* app);

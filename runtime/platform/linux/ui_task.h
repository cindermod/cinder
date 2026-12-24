#pragma once
// Runs a function of Cinder's on Phoenix's UI thread, between its other work (ui_task.cpp).

// fn: what the task runs. False: Phoenix's queue isn't known on this build.
bool ui_task_install(void (*fn)());
// From any thread: the function runs on the UI thread soon, once however often this is called before
// it does. False: it won't (Phoenix hasn't queued a task of its own yet, or its tasks look different).
bool ui_task_post();

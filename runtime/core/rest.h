#pragma once
// Cinder's own Discord REST requests through Phoenix's client (core/rest.cpp).
#include <functional>
#include <string>

// status 0 with an error text when the request did not produce a 2xx response.
using RestDone = std::function<void(int status, std::string body, std::string error)>;

void rest_install();
// method: Phoenix's tag (1 GET, 2 POST, 3 PUT, 4 DELETE, 8 PATCH). path: relative to the API root,
// e.g. "/users/@me". body: JSON text or "". `done` runs on Cinder's REST thread.
void cinder_rest(int method, const std::string& path, const std::string& body, RestDone done);

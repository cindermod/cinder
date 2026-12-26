#pragma once
#include "native/api.h"
// What a user plugin's own library can call (native/api.h). Nothing throws across it.
const CinderNativeApi* cinder_native_api();

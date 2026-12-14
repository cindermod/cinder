#include <windows.h>
#include <stdio.h>
#pragma comment(linker, "/DEPENDENTLOADFLAG:0x800")
int main(void) { printf("hello main, vpcore=%p\n", (void*)GetModuleHandleA("vpcore.dll")); return 0; }

package com.vistaarverse.leadmanagement;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Delivers the initial notification tap once the signed-in web UI can route it. */
@CapacitorPlugin(name = "ReminderLaunch")
public class ReminderLaunchPlugin extends Plugin {
    @PluginMethod
    public void consume(PluginCall call) {
        getActivity().runOnUiThread(() ->
            call.resolve(((MainActivity) getActivity()).takeLaunchReminder())
        );
    }
}

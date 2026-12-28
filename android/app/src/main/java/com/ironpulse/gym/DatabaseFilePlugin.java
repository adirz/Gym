package com.ironpulse.gym;

import android.util.AtomicFile;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;

/**
 * Keeps the workout database in the app's own folder. The built-in browser's storage lost the whole
 * file when the phone switched off without warning. AtomicFile replaces the old copy only after the
 * new one is safely on disk.
 */
@CapacitorPlugin(name = "DatabaseFile")
public class DatabaseFilePlugin extends Plugin {

    private AtomicFile file;

    @Override
    public void load() {
        file = new AtomicFile(new File(getContext().getFilesDir(), "ironpulse.sqlite"));
    }

    /** Resolves without data when nothing was saved yet, and rejects when a saved file can't be read. */
    @PluginMethod
    public void read(PluginCall call) {
        JSObject result = new JSObject();
        try {
            result.put("data", Base64.encodeToString(file.readFully(), Base64.NO_WRAP));
        } catch (IOException e) {
            if (file.getBaseFile().exists()) {
                call.reject("Your saved workouts could not be read: " + e.getMessage(), e);
                return;
            }
        }
        call.resolve(result);
    }

    @PluginMethod
    public void write(PluginCall call) {
        FileOutputStream out = null;
        try {
            byte[] bytes = Base64.decode(call.getString("data", ""), Base64.NO_WRAP);
            out = file.startWrite();
            out.write(bytes);
            file.finishWrite(out);
            call.resolve();
        } catch (IOException e) {
            if (out != null) file.failWrite(out);
            call.reject("Your workouts could not be saved: " + e.getMessage(), e);
        }
    }
}

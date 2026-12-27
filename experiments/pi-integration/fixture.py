# SPDX-License-Identifier: LicenseRef-MITNC-1.1
# Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
import sys

import gi
gi.require_version("Gtk", "3.0")
from gi.repository import Gtk, Gdk

window = Gtk.Window(title="Pidive fixture")
window.set_default_size(420, 180)
window.connect("destroy", Gtk.main_quit)
box = Gtk.Box(spacing=12, margin=16)
window.add(box)
css = Gtk.CssProvider()
css.load_from_data(b"button {color:white; font-size:22px; background-image:none;} #red {background-color:#b32630;} #blue {background-color:#1654be;}")
Gtk.StyleContext.add_provider_for_screen(Gdk.Screen.get_default(), css, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
clicks = []


def clicked(button):
    clicks.append(button.get_name())
    window.set_title("Pidive fixture | " + ",".join(clicks))


for color in ("red", "blue"):
    button = Gtk.Button(label=color)
    button.set_name(color)
    button.connect("clicked", clicked)
    box.pack_start(button, True, True, 0)
if "move" in sys.argv:
    def swap(control):
        box.reorder_child(button, 0)
        control.set_sensitive(False)
        window.set_title("Pidive fixture | moved")

    control = Gtk.Button(label="swap")
    control.connect("clicked", swap)
    box.pack_end(control, False, False, 0)

window.show_all()
Gtk.main()

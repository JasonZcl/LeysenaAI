using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using LeysenaAI;

internal static partial class Checks
{
    internal static void ScheduleTimeFieldChecks()
    {
        var field = new ScheduleTimeField { Width = 139 };
        var panel = new Grid();
        panel.Children.Add(field);
        var window = new Window
        {
            Content = panel, Width = 200, Height = 95, ShowInTaskbar = false, ShowActivated = false,
            Left = -12000, Top = -12000, WindowStartupLocation = WindowStartupLocation.Manual
        };
        try
        {
            window.Show();
            foreach (var input in new[] { "9:30", "09:30", "930", "0930", "09：30" })
            {
                field.Text = input;
                Verify(field.TryGetTime(out var time) && time == new TimeOnly(9, 30), "compatible 24-hour time formats");
            }
            foreach (var input in new[] { "24:00", "9:60", "", "1261" })
            {
                field.Text = input;
                Verify(!field.TryGetTime(out _), "time value range " + input);
            }
            field.Text = "09:30";
            var changes = 0;
            field.TimeChanged += (_, _) => changes++;
            field.OpenPicker.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
            Verify(field.IsPickerOpen && field.Hours.SelectedIndex == 9 && field.Minutes.SelectedIndex == 30,
                "picker opens at the typed time");
            if (Environment.GetEnvironmentVariable("LEYSENAAI_TASK_PREVIEW") is { } output)
            {
                field.UpdateLayout();
                field.Picker.Child.UpdateLayout();
                Capture(panel, System.IO.Path.Combine(output, "schedule-time-field.png"));
                Capture((FrameworkElement)field.Picker.Child, System.IO.Path.Combine(output, "schedule-time-picker.png"));
            }
            field.Hours.SelectedIndex = 21;
            field.Minutes.SelectedIndex = 43;
            Press(Key.Escape);
            Verify(!field.IsPickerOpen && changes == 0 && field.Text == "09:30", "Escape discards the pending time");
            field.OpenPicker.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
            field.Hours.SelectedIndex = 23;
            field.OnHour.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
            Press(Key.Enter);
            Verify(!field.IsPickerOpen && field.Text == "23:00" && changes == 1, "time picker applies one update");
            void Press(Key key)
            {
                var args = new KeyEventArgs(Keyboard.PrimaryDevice, PresentationSource.FromVisual(field.Hours),
                    Environment.TickCount, key) { RoutedEvent = Keyboard.PreviewKeyDownEvent };
                field.Hours.RaiseEvent(args);
                Verify(args.Handled && window.IsVisible, "picker keyboard actions remain inside the popup");
            }
        }
        finally { window.Close(); }
        Console.WriteLine("Verified direct time entry, hour/minute lists and pending time changes.");
    }
}
